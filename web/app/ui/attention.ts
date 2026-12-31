'use client';
// What needs you beyond the teams' own questions (rows 4 and 6), read from the engine every five seconds while Tiller is
// live: PA's team recommendations (a team is created only on your pick), requests to run a connector tool, and script
// runs a solo project chat waits on (its session approvals, native-owner.mjs:189-197; team lanes' arrive through the
// snapshot's pendingEdits instead). Each is a card with its choices; it pops up once and stays in Needs you until answered.
import { connectorTool } from './steps';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { EditPrompt, InboxItem, NativeEditApproval, Team } from '../../lib/teams-api';
import type { ConnectorApproval, PaInboxItem, TeamsClient } from './teams-client';
import { trackedSettingsSavePending, useTrackedSettingsSave } from './tracked-settings-save';

export type AttentionItem = Pick<InboxItem, 'id' | 'title' | 'proposed' | 'tried' | 'recommendation' | 'choices'>;
/** One card: who asks, from which team or project, and how its answer reaches the engine. */
export type Attention = { key: string; item: AttentionItem; who: string; teamName: string; answer: (choiceId: string) => Promise<unknown>; pending?: boolean };
export type AttentionNames = { project: (id: string) => string | null; owner: (id: string) => string | null };

/** A team script request is an exact, one-time decision; it is not an edit-mode grant. */
export function teamScriptAttention(edit: EditPrompt, team: Team, answer: (id: string, approved: boolean) => Promise<unknown>): Attention {
  const script = typeof edit.input?.name === 'string' ? edit.input.name : 'connector';
  const who = team.lanes.find((lane) => lane.id === edit.laneId)?.name ?? 'Manager';
  return {
    key: `edit:${edit.id}`, who, teamName: team.name,
    item: { id: edit.id, title: `Run script ${script}?`, proposed: `${edit.patch}\nThis one-time request expires 10 minutes after it was made.`, tried: '', recommendation: '',
      choices: [{ id: 'allow', label: 'Allow once' }, { id: 'deny', label: 'Deny' }] },
    answer: (choice) => answer(edit.id, choice === 'allow'),
  };
}

const REFRESH_MS = 5_000;
const INPUT_MAX = 400;
const inputText = (input: unknown) => {
  if (input === undefined || input === null) return '';
  const text = JSON.stringify(input);
  return `With ${text.length > INPUT_MAX ? text.slice(0, INPUT_MAX) + '…' : text}`;
};

export function useAttention(client: TeamsClient | undefined, active: boolean, names: AttentionNames): Attention[] {
  const [pa, setPa] = useState<PaInboxItem[]>([]);
  const [approvals, setApprovals] = useState<ConnectorApproval[]>([]);
  const [scripts, setScripts] = useState<{ projectId: string; chat: string; approval: NativeEditApproval; refreshError?: boolean }[]>([]);
  const [scriptPending, setScriptPending] = useState<Set<string>>(() => new Set());
  const scriptInFlight = useRef(new Set<string>());
  const enabled = useRef(false);
  const epoch = useRef(0);
  const sequence = useRef(0);
  const applied = useRef({ pa: 0, approvals: 0, scripts: 0 });
  // Test doubles of the client may leave out session and answerEdit, so their presence is checked at run time.
  const sessions = !!client?.chats && typeof client.session === 'function' && typeof client.answerEdit === 'function';
  const supported = !!client && (!!client.paInbox || !!client.approvals || sessions);
  const read = useCallback(() => {
    if (!client || !enabled.current) return;
    const serial = ++sequence.current;
    const currentEpoch = epoch.current;
    const fresh = (kind: 'pa' | 'approvals' | 'scripts') => {
      if (!enabled.current || epoch.current !== currentEpoch || serial <= applied.current[kind]) return false;
      applied.current[kind] = serial;
      return true;
    };
    if (client.paInbox) void client.paInbox().then((value) => { if (fresh('pa')) setPa(value); }, () => {});
    if (client.approvals) void client.approvals().then((value) => { if (fresh('approvals')) setApprovals(value); }, () => {});
    if (client.chats && sessions) {
      void client.chats().then(async ({ chats, runs }) => {
        // Initial project runs can be active while their chat's busy flag is false.
        // Team lanes' and managers' approvals come through the team snapshot instead.
        const activeRuns = new Set((runs ?? []).filter((run) => ['Running', 'Checking', 'Delivering'].includes(run.status)).map((run) => run.chat_id));
        const waiting = chats.filter((c) => (c.busy || activeRuns.has(c.id)) && c.project_id && !c.archived && c.role !== 'Lane' && c.role !== 'Manager');
        const read = await Promise.allSettled(waiting.map(async (c) => ((await client.session(c.project_id!, c.id)).approvals ?? [])
          .filter((a) => a.tool === 'script_run').map((approval) => ({ projectId: c.project_id!, chat: c.title, approval }))));
        if (fresh('scripts')) setScripts((previous) => read.flatMap((r, i) => r.status === 'fulfilled' ? r.value
          : previous.filter((item) => item.projectId === waiting[i].project_id && item.approval.session === waiting[i].id)
            .map((item) => ({ ...item, chat: waiting[i].title, refreshError: true }))));
      }, () => { if (fresh('scripts')) setScripts((items) => items.map((item) => ({ ...item, refreshError: true }))); });
    }
  }, [client, sessions]);
  const approvalDecision = useTrackedSettingsSave('mcp-approval-decision', read);
  useEffect(() => {
    if (!active || !supported) return;
    enabled.current = true;
    read();
    const timer = setInterval(read, REFRESH_MS);
    window.addEventListener('tiller:connector-approval-changed', read);
    return () => { enabled.current = false; epoch.current++; clearInterval(timer); window.removeEventListener('tiller:connector-approval-changed', read); };
  }, [active, supported, read]);
  if (!active || !client) return [];
  const after = <T,>(p: Promise<T>) => p.then((r) => { read(); return r; });
  return [
    ...(client.paChoose ? pa.map((r): Attention => ({
      key: `pa:${r.id}`, who: 'PA', teamName: names.project(r.projectId) ?? 'New team',
      item: { id: r.id, title: r.title, proposed: r.proposed, tried: '', recommendation: r.recommendation, choices: r.choices },
      answer: (choiceId) => after(client.paChoose!(r.id, choiceId)),
    })) : []),
    ...(client.decideApproval ? approvals.filter((a) => typeof a.request?.nonce === 'string').map((a): Attention => ({
      key: `approval:${a.id}`, who: names.owner(a.owner) ?? `A ${a.kind}`, teamName: names.project(a.project) ?? a.project,
      pending: approvalDecision.operation.pending,
      item: { id: a.id, title: `Run ${a.request.tool ? connectorTool(a.request.tool) ?? a.request.tool : 'a connector tool'}?`, proposed: inputText(a.request.input), tried: '', recommendation: '',
        choices: [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny' }] },
      answer: async (choiceId) => {
        if (trackedSettingsSavePending('mcp-approval-decision')) throw new Error('Another MCP decision is still being sent.');
        let failed = false;
        let failure: unknown;
        let result: unknown;
        await approvalDecision.run(async () => {
          try { result = await client.decideApproval!(a.id, a.request.nonce!, choiceId === 'allow'); }
          catch (error) { failed = true; failure = error; throw error; }
        }, { subject: a.request.tool ?? 'connector tool', keys: [choiceId, a.id] });
        if (failed) throw failure;
        if (enabled.current) {
          applied.current.approvals = ++sequence.current;
          setApprovals((items) => items.filter((item) => item.id !== a.id || item.request?.nonce !== a.request.nonce));
        }
        read();
        return result;
      },
    })) : []),
    ...(sessions ? scripts.map(({ projectId, chat, approval: a, refreshError }): Attention => {
      const pin = a.approval_context?.pin;
      const args = Array.isArray(a.input.arguments) ? `Arguments: ${JSON.stringify(a.input.arguments)}` : '';
      const runs = pin ? `Runs ${pin.executable}${pin.keys.length ? ` with keys ${pin.keys.join(', ')}` : ' with no keys'}` : '';
      const actionKey = JSON.stringify([a.session, a.epoch, a.id]);
      return {
        key: `script:${a.id}`, who: chat, teamName: names.project(projectId) ?? projectId, pending: scriptPending.has(actionKey),
        item: { id: a.id, title: `Run script ${typeof a.input.name === 'string' ? a.input.name : ''}?`.replace(' ?', '?'), proposed: [...[args, runs].filter(Boolean), 'One-time request; expires after 10 minutes.', ...(refreshError ? ['Could not refresh this request; it may have expired.'] : [])].join(' · '), tried: '', recommendation: '',
          choices: [{ id: 'allow', label: 'Allow once' }, { id: 'deny', label: 'Deny' }] },
        answer: async (choiceId) => {
          if (scriptInFlight.current.has(actionKey)) return;
          scriptInFlight.current.add(actionKey);
          setScriptPending((items) => new Set(items).add(actionKey));
          try {
            const result = await client.answerEdit!(projectId, a.session, a.id, { epoch: a.epoch, approved: choiceId === 'allow' });
            if (enabled.current) {
              applied.current.scripts = ++sequence.current;
              setScripts((items) => items.filter((item) => item.approval.id !== a.id || item.approval.epoch !== a.epoch || item.approval.session !== a.session));
            }
            read();
            return result;
          } finally {
            scriptInFlight.current.delete(actionKey);
            setScriptPending((items) => { const next = new Set(items); next.delete(actionKey); return next; });
          }
        },
      };
    }) : []),
  ];
}

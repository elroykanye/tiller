'use client';
// What needs you beyond the teams' own questions (rows 4 and 6), read from the engine every five seconds while Tiller is
// live: PA's team recommendations (a team is created only on your pick), requests to run a connector tool, and script
// runs a solo project chat waits on (its session approvals, native-owner.mjs:189-197; team lanes' arrive through the
// snapshot's pendingEdits instead). Each is a card with its choices; it pops up once and stays in Needs you until answered.
import { connectorTool } from './steps';
import { useCallback, useEffect, useState } from 'react';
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
  const [scripts, setScripts] = useState<{ projectId: string; chat: string; approval: NativeEditApproval }[]>([]);
  // Test doubles of the client may leave out session and answerEdit, so their presence is checked at run time.
  const sessions = !!client?.chats && typeof client.session === 'function' && typeof client.answerEdit === 'function';
  const supported = !!client && (!!client.paInbox || !!client.approvals || sessions);
  const read = useCallback(() => {
    if (!client) return;
    if (client.paInbox) void client.paInbox().then(setPa, () => {});
    if (client.approvals) void client.approvals().then(setApprovals, () => {});
    if (client.chats && sessions) {
      void client.chats().then(async ({ chats }) => {
        // An approval holds its chat busy; a lane's or manager's comes through the team snapshot instead.
        const waiting = chats.filter((c) => c.busy && c.project_id && !c.archived && c.role !== 'Lane' && c.role !== 'Manager');
        const read = await Promise.allSettled(waiting.map(async (c) => ((await client.session(c.project_id!, c.id)).approvals ?? [])
          .filter((a) => a.tool === 'script_run').map((approval) => ({ projectId: c.project_id!, chat: c.title, approval }))));
        setScripts(read.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])));
      }, () => {});
    }
  }, [client, sessions]);
  const approvalDecision = useTrackedSettingsSave('mcp-approval-decision', read);
  useEffect(() => {
    if (!active || !supported) return;
    read();
    const timer = setInterval(read, REFRESH_MS);
    window.addEventListener('tiller:connector-approval-changed', read);
    return () => { clearInterval(timer); window.removeEventListener('tiller:connector-approval-changed', read); };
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
        read();
        return result;
      },
    })) : []),
    ...(sessions ? scripts.map(({ projectId, chat, approval: a }): Attention => {
      const pin = a.approval_context?.pin;
      const args = Array.isArray(a.input.arguments) ? `Arguments: ${JSON.stringify(a.input.arguments)}` : '';
      const runs = pin ? `Runs ${pin.executable}${pin.keys.length ? ` with keys ${pin.keys.join(', ')}` : ' with no keys'}` : '';
      return {
        key: `script:${a.id}`, who: chat, teamName: names.project(projectId) ?? projectId,
        item: { id: a.id, title: `Run script ${typeof a.input.name === 'string' ? a.input.name : ''}?`.replace(' ?', '?'), proposed: [args, runs].filter(Boolean).join(' · '), tried: '', recommendation: '',
          choices: [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny' }] },
        answer: (choiceId) => after(client.answerEdit!(projectId, a.session, a.id, { epoch: a.epoch, approved: choiceId === 'allow' })),
      };
    }) : []),
  ];
}

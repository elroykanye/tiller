'use client';
// What needs you beyond the teams' own questions (rows 4 and 6), read from the engine every five seconds while Tiller is
// live: PA's team recommendations (a team is created only on your pick) and requests to run a connector tool. Each is a
// card with the engine's own choices; it pops up once and stays in Needs you until it is answered.
import { useCallback, useEffect, useState } from 'react';
import type { InboxItem } from '../../lib/teams-api';
import type { ConnectorApproval, PaInboxItem, TeamsClient } from './teams-client';

export type AttentionItem = Pick<InboxItem, 'id' | 'title' | 'proposed' | 'tried' | 'recommendation' | 'choices'>;
/** One card: who asks, from which team or project, and how its answer reaches the engine. */
export type Attention = { key: string; item: AttentionItem; who: string; teamName: string; answer: (choiceId: string) => Promise<unknown> };
export type AttentionNames = { project: (id: string) => string | null; owner: (id: string) => string | null };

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
  const supported = !!client && (!!client.paInbox || !!client.approvals);
  const read = useCallback(() => {
    if (!client) return;
    if (client.paInbox) void client.paInbox().then(setPa, () => {});
    if (client.approvals) void client.approvals().then(setApprovals, () => {});
  }, [client]);
  useEffect(() => {
    if (!active || !supported) return;
    read();
    const timer = setInterval(read, REFRESH_MS);
    return () => clearInterval(timer);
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
      item: { id: a.id, title: `Run ${a.request.tool ?? 'a connector tool'}?`, proposed: inputText(a.request.input), tried: '', recommendation: '',
        choices: [{ id: 'allow', label: 'Allow' }, { id: 'deny', label: 'Deny' }] },
      answer: (choiceId) => after(client.decideApproval!(a.id, a.request.nonce!, choiceId === 'allow')),
    })) : []),
  ];
}

'use client';

import { createContext, useContext, useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';

type Drafts = Record<string, string>;
// A failed submission is kept alongside any text typed after it was sent.
export const restoreUnsentDraft = (submitted: string, newer: string) => newer ? `${submitted}\n\n${newer}` : submitted;
type SendKind = 'turn' | 'queued';
export type DraftSendState = { kind: SendKind; error?: never } | { kind?: never; error: string };
export type BeginDraftSend = (kind: SendKind, text: string) => ((error?: string) => void) | null;
type DraftStore = {
  drafts: Drafts;
  setDrafts: Dispatch<SetStateAction<Drafts>>;
  sends: Record<string, DraftSendState>;
  beginSend: (id: string, kind: SendKind, text: string) => ReturnType<BeginDraftSend>;
  notice: string | null;
  blocked: boolean;
  retryLoading: () => void;
  uncertain: Record<string, boolean>;
  confirmUncertain: (id: string) => void;
};
const LEGACY_KEY = 'tiller.chat-drafts.v1';
const STORE_KEY = 'tiller.chat-drafts.v2';
const DraftContext = createContext<DraftStore | null>(null);

export const useChatDrafts = () => useContext(DraftContext);

export function ChatDraftProvider({ children }: { children: ReactNode }) {
  const [drafts, showDrafts] = useState<Drafts>({});
  const saved = useRef<{ drafts: Drafts; pending: Drafts; uncertain: Record<string, boolean> }>({ drafts: {}, pending: {}, uncertain: {} });
  const [uncertain, showUncertain] = useState<Record<string, boolean>>({});
  const earlyEdits = useRef<Drafts>({});
  const [sends, setSends] = useState<Record<string, DraftSendState>>({});
  const sending = useRef(new Set<string>());
  const mounted = useRef(true);
  const ready = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(true);

  const save = (next: { drafts: Drafts; pending: Drafts; uncertain: Record<string, boolean> }) => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(next)); setNotice((current) => current?.startsWith('Could not save') ? null : current); return true; }
    catch { setNotice('Could not save this draft locally. Keep this window open.'); return false; }
  };
  const setDrafts: Dispatch<SetStateAction<Drafts>> = (update) => {
    const nextDrafts = typeof update === 'function' ? update(saved.current.drafts) : update;
    const next = { ...saved.current, drafts: nextDrafts };
    if (!ready.current) {
      for (const id of new Set([...Object.keys(saved.current.drafts), ...Object.keys(nextDrafts)])) {
        if (saved.current.drafts[id] !== nextDrafts[id]) earlyEdits.current[id] = nextDrafts[id] ?? '';
      }
      saved.current = next; showDrafts(nextDrafts); return;
    }
    saved.current = next; showDrafts(nextDrafts); save(next);
  };
  const beginSend: DraftStore['beginSend'] = (id, kind, text) => {
    if (!ready.current || saved.current.uncertain[id] || sending.current.has(id) || (saved.current.drafts[id] ?? '') !== text) return null;
    const next = { ...saved.current, drafts: { ...saved.current.drafts, [id]: '' }, pending: { ...saved.current.pending, [id]: text } };
    if (!save(next)) { setSends((all) => ({ ...all, [id]: { error: 'Could not save the pending message locally' } })); return null; }
    saved.current = next; showDrafts(next.drafts);
    sending.current.add(id);
    setSends((all) => ({ ...all, [id]: { kind } }));
    return (error) => {
      if (!mounted.current) return;
      sending.current.delete(id);
      const current = saved.current;
      const { [id]: pending, ...remaining } = current.pending;
      const nextDrafts = error !== undefined && pending !== undefined
        ? { ...current.drafts, [id]: restoreUnsentDraft(pending, current.drafts[id] ?? '') }
        : current.drafts;
      const nextUncertain = error !== undefined ? { ...current.uncertain, [id]: true } : current.uncertain;
      const next = { drafts: nextDrafts, pending: remaining, uncertain: nextUncertain };
      saved.current = next; showDrafts(nextDrafts); showUncertain(nextUncertain); save(next);
      setSends((all) => {
        if (error !== undefined) return { ...all, [id]: { error } };
        const { [id]: _finished, ...rest } = all;
        return rest;
      });
    };
  };

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const confirmUncertain = (id: string) => {
    if (!ready.current) return;
    const { [id]: _removed, ...rest } = saved.current.uncertain;
    const next = { ...saved.current, uncertain: rest };
    if (!save(next)) return;
    saved.current = next; showUncertain(rest);
    if (!Object.values(rest).some(Boolean)) setNotice((current) => current?.startsWith('A send was interrupted') ? null : current);
    setSends((all) => { const { [id]: _finished, ...remaining } = all; return remaining; });
  };

  const retryLoading = () => {
    if (ready.current) return;
    try {
      const raw = localStorage.getItem(STORE_KEY);
      const legacy = raw === null ? localStorage.getItem(LEGACY_KEY) : null;
      const valid = (value: unknown): value is Drafts => !!value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every((item) => typeof item === 'string');
      const stored: unknown = raw !== null ? JSON.parse(raw) : legacy !== null ? JSON.parse(legacy) : {};
      const value = raw !== null ? stored as { drafts?: unknown; pending?: unknown; uncertain?: unknown } : { drafts: stored, pending: {}, uncertain: {} };
      if (!value || !valid(value.drafts) || !valid(value.pending)) throw new Error('Invalid saved chat drafts');
      const flags = value.uncertain ?? {};
      if (!flags || typeof flags !== 'object' || Array.isArray(flags) || !Object.values(flags).every((item) => typeof item === 'boolean')) throw new Error('Invalid saved draft status');
      const restoredUncertain = { ...flags as Record<string, boolean> };
      const restored = { ...value.drafts };
      for (const [id, text] of Object.entries(value.pending)) { restored[id] = restoreUnsentDraft(text, restored[id] ?? ''); restoredUncertain[id] = true; }
      for (const [id, text] of Object.entries(earlyEdits.current)) {
        if (text) restored[id] = restored[id] ? restoreUnsentDraft(restored[id], text) : text;
      }
      const next = { drafts: restored, pending: {}, uncertain: restoredUncertain };
      if (!save(next)) return;
      saved.current = next; showDrafts(restored); showUncertain(restoredUncertain); ready.current = true; setBlocked(false);
      setNotice(Object.keys(value.pending).length ? 'A send was interrupted. Check the conversation before resending the restored text.' : null);
    } catch { setNotice('Could not read saved chat drafts. They have not been overwritten.'); }
  };
  useEffect(() => { retryLoading(); }, []);

  return <DraftContext.Provider value={{ drafts, setDrafts, sends, beginSend, notice, blocked, retryLoading, uncertain, confirmUncertain }}>{children}</DraftContext.Provider>;
}

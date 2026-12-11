'use client';

import { createContext, useContext, useEffect, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';

type Drafts = Record<string, string>;
type SendKind = 'turn' | 'queued';
export type DraftSendState = { kind: SendKind; error?: never } | { kind?: never; error: string };
export type BeginDraftSend = (kind: SendKind) => ((error?: string) => void) | null;
type DraftStore = {
  drafts: Drafts;
  setDrafts: Dispatch<SetStateAction<Drafts>>;
  sends: Record<string, DraftSendState>;
  beginSend: (id: string, kind: SendKind) => ReturnType<BeginDraftSend>;
  notice: string | null;
};
const STORE_KEY = 'tiller.chat-drafts.v1';
const DraftContext = createContext<DraftStore | null>(null);

export const useChatDrafts = () => useContext(DraftContext);

export function ChatDraftProvider({ children }: { children: ReactNode }) {
  const [drafts, setDrafts] = useState<Drafts>({});
  const [sends, setSends] = useState<Record<string, DraftSendState>>({});
  const sending = useRef(new Set<string>());
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const beginSend: DraftStore['beginSend'] = (id, kind) => {
    if (sending.current.has(id)) return null;
    sending.current.add(id);
    setSends((all) => ({ ...all, [id]: { kind } }));
    return (error) => {
      sending.current.delete(id);
      setSends((all) => {
        if (error !== undefined) return { ...all, [id]: { error } };
        const { [id]: _finished, ...rest } = all;
        return rest;
      });
    };
  };

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const stored: unknown = JSON.parse(raw);
        if (!stored || typeof stored !== 'object' || Array.isArray(stored) || !Object.values(stored).every((value) => typeof value === 'string')) {
          throw new Error('Invalid saved chat drafts');
        }
        setDrafts(stored as Drafts);
      }
      setReady(true);
    } catch { setNotice('Could not read saved chat drafts. They have not been overwritten.'); }
  }, []);

  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(Object.entries(drafts).filter(([, value]) => value))));
      setNotice(null);
    } catch { setNotice('Could not update saved chat drafts. Keep this window open; previously sent text may reappear after restart.'); }
  }, [drafts, ready]);

  return <DraftContext.Provider value={{ drafts, setDrafts, sends, beginSend, notice }}>{children}</DraftContext.Provider>;
}

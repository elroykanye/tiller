'use client';

import { useEffect, useState } from 'react';
import { SessionDirectory } from './session-directory';
import { NativeSessionView } from './native-session-view';

type Selection = { id: string; project: string; title: string; nonce?: number };
type SessionRef = Pick<Selection, 'id' | 'project'>;
/** Native sessions stay mounted in tabs so switching does not discard drafts. `directory` changes when the header's
 *  Sessions button opens the workspace, which shows the directory again (sweep K3); `ownerStates` names, per
 *  "project:session", what its lane or manager is doing on the board, so a stopped lane never reads "idle" (sweep B13). */
export function SessionNavigator({ open, active = true, parkedManagers = [], directory = 0, ownerStates = {} }: {
  open?: Selection | null; active?: boolean; parkedManagers?: SessionRef[]; directory?: number; ownerStates?: Record<string, string>;
}) {
  const [tabs, setTabs] = useState<Selection[]>(open ? [open] : []);
  const [selected, setSelected] = useState<string | null>(open ? `${open.project}:${open.id}` : null);
  const choose = (item: Selection) => {
    setTabs((current) => current.some((tab) => tab.id === item.id && tab.project === item.project) ? current : [...current, item]);
    setSelected(`${item.project}:${item.id}`);
  };
  useEffect(() => { if (open) choose(open); }, [open]);
  useEffect(() => { if (directory) setSelected(null); }, [directory]);
  return <section aria-label="Sessions workspace">
    <div className="c-bpane-tabs c-session-tabs" role="tablist" aria-label="Session tabs">
      <button type="button" role="tab" className="c-bpane-tab" aria-selected={selected === null} onClick={() => setSelected(null)}>All sessions</button>
      {tabs.map((tab) => <button type="button" role="tab" className="c-bpane-tab" key={`${tab.project}:${tab.id}`} aria-selected={selected === `${tab.project}:${tab.id}`} onClick={() => setSelected(`${tab.project}:${tab.id}`)}>{tab.title}</button>)}
    </div>
    <div hidden={selected !== null}><SessionDirectory active={active && selected === null} onOpen={(id, project, title) => choose({ id, project, title })} /></div>
    {tabs.map((tab) => <div key={`${tab.project}:${tab.id}`} hidden={selected !== `${tab.project}:${tab.id}`}>
      <NativeSessionView project={tab.project} session={tab.id} title={tab.title} active={active && selected === `${tab.project}:${tab.id}`} ownerState={ownerStates[`${tab.project}:${tab.id}`]}
        planningStopped={parkedManagers.some((manager) => manager.id === tab.id && manager.project === tab.project)} onBack={() => setSelected(null)} />
    </div>)}
  </section>;
}

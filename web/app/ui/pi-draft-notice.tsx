'use client';

import { Button } from '@mantine/core';
import { Actions } from './settings-parts';

export function PiDraftStatus({ dirty, conflicts }: { dirty: boolean; conflicts: string[] }) {
  return <>
    <p className="c-meta" aria-live="polite">{dirty ? 'Unsaved changes.' : 'No unsaved changes.'}</p>
    {conflicts.length > 0 && <div role="alert" className="c-meta">
      These settings changed in another window: {conflicts.join('; ')}. Review the current values before keeping your edits.
    </div>}
  </>;
}

export function PiDraftNotice({ dirty, conflicts, busy, onDiscard, onCheck, onRebase }: {
  dirty: boolean; conflicts: string[]; busy: boolean; onDiscard: () => void; onCheck: () => void; onRebase: () => void;
}) {
  if (!dirty) return null;
  return <>
    <p className="c-meta">Unsaved changes stay in this window until it reloads or closes.</p>
    <Actions>
      <Button variant="default" type="button" disabled={busy} onClick={onDiscard}>Discard unsaved changes</Button>
      <Button variant="default" type="button" disabled={busy} onClick={onCheck}>Check current Pi settings</Button>
      {conflicts.length > 0 && <Button variant="default" type="button" disabled={busy} onClick={onRebase}>Keep my edits</Button>}
    </Actions>
  </>;
}

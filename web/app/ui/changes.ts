// The Changes view model: the verified file edits Pi recorded in a task's native session (TEAMS-API.md request 4).
// A verified patch is carried up to 64 KiB; past that only its counts may be there, and an edit with neither stays
// unmeasured rather than counted as zero.
import type { NativeConversation } from '../../lib/teams-api';
import { parseUnifiedDiff, type DiffFile } from './conversation';

export type ChangedFile = {
  path: string; status: DiffFile['status'] | 'changed';
  /** Summed over the file's edits, so a line edited twice counts twice ("Applied edits"); null when unmeasured. */
  added: number | null; removed: number | null;
  edits: DiffFile[];
  /** Edits whose patch the session did not carry. */
  uncaptured: number;
};
export type TaskChanges = { files: ChangedFile[] };

const filePatch = (path: string, patch: string): DiffFile | undefined =>
  parseUnifiedDiff(patch.includes('diff --git ') ? patch : `diff --git a/${path} b/${path}\n${patch}`)[0];

export function changesFromNative(native: NativeConversation): TaskChanges {
  const files: ChangedFile[] = [];
  for (const n of native.entries ?? []) {
    const v = n.verified;
    if (!v) continue;
    let f = files.find((x) => x.path === v.path);
    if (!f) { f = { path: v.path, status: 'modified', added: 0, removed: 0, edits: [], uncaptured: 0 }; files.push(f); }
    const diff = v.patch ? filePatch(v.path, v.patch) : undefined;
    const counts = diff ? { added: diff.added, removed: diff.removed } : v.changes ?? null;
    if (diff) f.edits.push(diff); else f.uncaptured++;
    if (f.edits.length + f.uncaptured === 1) f.status = diff?.status ?? 'modified';
    else if (diff?.status === 'deleted') f.status = 'deleted';
    f.added = counts && f.added != null ? f.added + counts.added : null;
    f.removed = counts && f.removed != null ? f.removed + counts.removed : null;
  }
  return { files };
}

'use client';
// The Changes tab (prototype review.png): the files the task edited, verified by Pi, beside the selected file's diff.
// A task ready for review gets Accept and Return, sent as review_task. Neither merges a branch, so nothing here says
// merge; without a review route both stay disabled and say why.
import { useId, useState } from 'react';
import { GitBranch } from 'lucide-react';
import type { TaskChanges } from './changes';
import { Diff, NOT_CONNECTED } from './chat';

export const FILE_LETTER = { modified: 'M', added: 'A', deleted: 'D' } as const;

/** Unmeasured counts read as a dash, never as zero. */
export function FileCounts({ added, removed }: { added: number | null; removed: number | null }) {
  return added == null || removed == null
    ? <span className="c-diffstat" data-tip="Not measured">–</span>
    : <span className="c-diffstat"><span className="c-add">+{added}</span> <span className="c-rem">−{removed}</span></span>;
}

export function ChangesView({ changes, branch, applied, reviewing, onReview, initialPath = null }: {
  changes: TaskChanges; branch: string | null; applied: string | null; reviewing: boolean; onReview?: (accepted: boolean) => void;
  /** The file to open first, e.g. picked in the side panel. */
  initialPath?: string | null;
}) {
  const [picked, setPicked] = useState(() => Math.max(0, changes.files.findIndex((f) => f.path === initialPath)));
  const why = useId();
  const files = changes.files;
  const at = Math.min(picked, Math.max(files.length - 1, 0));
  const file = files[at];
  const move = (d: number) => setPicked(Math.max(0, Math.min(files.length - 1, at + d)));

  return (
    <div>
      {files.length === 0 ? (
        // The engine's totals can arrive before the session is read; then say so rather than contradict them.
        <p className="c-empty">{applied ? `${applied}. Their diffs have not been read yet.` : 'No verified edits in this task yet.'}</p>
      ) : (
        <div className="c-settings">
          <div>
            <h2 className="c-group-label">Files</h2>
            <ul className="c-palette-list" role="listbox" aria-label="Changed files" tabIndex={0} aria-activedescendant={`${why}-f${at}`}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
                else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
              }}>
              {files.map((f, i) => (
                <li key={f.path} id={`${why}-f${i}`} role="option" aria-selected={i === at} className="c-palette-item" onClick={() => setPicked(i)}>
                  <span className="c-diffstat">{FILE_LETTER[f.status]}</span>{' '}
                  <span className="c-task-note-text c-path-start" data-tip={f.path}><bdi>{f.path}</bdi></span>{' '}
                  <FileCounts added={f.added} removed={f.removed} />
                </li>
              ))}
            </ul>
            {applied && <p className="c-meta">{applied}</p>}
          </div>
          <div className="c-card">
            <div className="c-card-head">
              <code>{file.path}</code>
              {branch && <span className="c-chip"><GitBranch size={13} aria-hidden="true" />{branch}</span>}
              {file.edits.length > 1 && <span className="c-meta">{file.edits.length} edits</span>}
            </div>
            {file.edits.map((d, i) => <Diff key={i} file={d} />)}
            {file.uncaptured > 0 && (
              <p className="c-card-head c-meta">
                {file.uncaptured === 1 ? 'This edit was verified, but its patch was not captured' : `${file.uncaptured} edits were verified, but their patch was not captured`}
                {' '}(the session carries patches up to 64 KiB).
              </p>
            )}
          </div>
        </div>
      )}
      {reviewing && (
        <div className="c-card-foot" role="group" aria-label="Review">
          <span className="c-meta">Ready for review. Return sends it back for another pass.</span>
          <span className="c-crow-fill" />
          {(['Return for another pass', 'Accept'] as const).map((label) => (
            <button key={label} type="button" className={`c-btn${label === 'Accept' ? ' c-btn-primary' : ' c-btn-ghost'}`} disabled={!onReview}
              aria-describedby={onReview ? undefined : why} data-tip={onReview ? undefined : NOT_CONNECTED}
              onClick={() => onReview?.(label === 'Accept')}>{label}</button>
          ))}
          {!onReview && <span id={why} className="c-sr">{NOT_CONNECTED}</span>}
        </div>
      )}
    </div>
  );
}

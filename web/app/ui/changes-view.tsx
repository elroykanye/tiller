'use client';
// The Changes tab (prototype review.png): the files the task edited, verified by Pi, beside the selected file's diff.
// A task ready for review gets Accept and Return, sent as review_task. Neither merges a branch, so nothing here says
// merge; without a review route both stay disabled and say why.
import { useDiffHighlight, lineText } from './diff-highlight';
import { Fragment, useId, useState, type ReactNode } from 'react';
import { GitBranch } from 'lucide-react';
import type { TaskChanges } from './changes';
import { NOT_CONNECTED } from './chat';
import type { DiffFile, DiffLine } from './conversation';
import { Button } from '@mantine/core';

export type ReviewComment = { id: string; path: string; oldLine: number | null; newLine: number | null; lineText: string; text: string; sent: boolean };
export type CommentAnchor = Omit<ReviewComment, 'id' | 'sent' | 'text'>;

const onLine = (c: { oldLine: number | null; newLine: number | null }, line: DiffLine) => c.oldLine === line.old && c.newLine === line.new;
const lineName = (c: { oldLine: number | null; newLine: number | null }) => (c.newLine != null ? `new line ${c.newLine}` : `old line ${c.oldLine}`);

/** One saved review comment (prototype commentBox): who wrote it, the text, and whether it went to the agent. */
export function CommentBox({ comment, onDelete, busy = false, where = false }: { comment: ReviewComment; onDelete?: (id: string) => void; busy?: boolean; where?: boolean }) {
  return (
    <div className="c-lc">
      {where && <p className="c-meta">{comment.path} · {lineName(comment)}</p>}
      <span className="c-lc-who">You</span>{comment.text} <span className="c-meta">· {comment.sent ? 'Sent' : 'Draft'}</span>
      {!comment.sent && onDelete && <Button variant="subtle" className="c-lc-del" type="button" disabled={busy} aria-label="Delete comment" onClick={() => onDelete(comment.id)}>Delete</Button>}
    </div>
  );
}

export const FILE_LETTER = { modified: 'M', added: 'A', deleted: 'D', changed: '•' } as const;

/** Unmeasured counts read as a dash, never as zero. */
export function FileCounts({ added, removed }: { added: number | null; removed: number | null }) {
  return added == null || removed == null
    ? <span className="c-diffstat" data-tip="Not measured">–</span>
    : <span className="c-diffstat"><span className="c-add">+{added}</span> <span className="c-rem">−{removed}</span></span>;
}

// A changed file as the prototype .rf row: the status letter, the path (its end kept in view) and the line counts, on one line.
// The side panel and the Changes tab list draw the same row.
export function FileRow({ status, path, added, removed }: { status: keyof typeof FILE_LETTER; path: string; added: number | null; removed: number | null }) {
  return <><span className="c-rf-b" data-status={status} aria-label={status === 'changed' ? 'Changed; file status not measured' : undefined}>{FILE_LETTER[status]}</span>{' '}<span className="c-rf-name" data-tip={path}><bdi>{path}</bdi></span>{' '}<FileCounts added={added} removed={removed} /></>;
}

export function ChangesView({ changes, branch, applied, reviewing, onReview, initialPath = null, comments = [], onAddComment, onDeleteComment, onSendComments, sendingComments = false }: {
  changes: TaskChanges; branch: string | null; applied: string | null; reviewing: boolean; onReview?: (accepted: boolean) => void;
  /** The file to open first, e.g. picked in the side panel. */
  initialPath?: string | null;
  comments?: ReviewComment[]; onAddComment?: (comment: CommentAnchor & { text: string }) => void; onDeleteComment?: (id: string) => void; onSendComments?: () => void; sendingComments?: boolean;
}) {
  const [anchor, setAnchor] = useState<CommentAnchor | null>(null);
  const [commentText, setCommentText] = useState('');
  const drafts = comments.filter((comment) => !comment.sent);
  const [picked, setPicked] = useState(() => Math.max(0, changes.files.findIndex((f) => f.path === initialPath)));
  const why = useId();
  const files = changes.files;
  const at = Math.min(picked, Math.max(files.length - 1, 0));
  const file = files[at];
  const move = (d: number) => setPicked(Math.max(0, Math.min(files.length - 1, at + d)));
  const closeForm = () => { setAnchor(null); setCommentText(''); };
  // Saved comments and the open form sit inside the diff, right under their line (prototype renderReview).
  const below = (line: DiffLine): ReactNode => <>
    {comments.filter((c) => c.path === file?.path && onLine(c, line)).map((c) => (
      <div key={c.id} role="row" className="c-diff-cmt"><div role="cell"><CommentBox comment={c} onDelete={onDeleteComment} busy={sendingComments} /></div></div>
    ))}
    {anchor && anchor.path === file?.path && onLine(anchor, line) && (
      <div role="row" className="c-diff-cmt"><div role="cell">
        <div className="c-lc" role="group" aria-label="New line comment">
          <textarea className="c-field" aria-label="Comment" autoFocus placeholder={`Comment on line ${anchor.newLine ?? anchor.oldLine}…`} value={commentText}
            onChange={(event) => setCommentText(event.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); closeForm(); } }} />
          <div className="c-lc-acts">
            <Button variant="subtle" type="button" onClick={closeForm}>Cancel</Button>
            <Button variant="filled" type="button" disabled={!commentText.trim()} onClick={() => { if (onAddComment && commentText.trim()) onAddComment({ ...anchor, text: commentText.trim() }); closeForm(); }}>Add comment</Button>
          </div>
        </div>
      </div></div>
    )}
  </>;
  const lines = file ? file.edits.flatMap((d) => d.lines) : [];
  const stray = file ? comments.filter((c) => c.path === file.path && !lines.some((l) => onLine(c, l))) : [];

  // The review bar (prototype .rbar): pinned under the diff column.
  // Drafts ready to send replace Accept as the primary action, as in the prototype.
  const reviewBar = (reviewing || drafts.length > 0) && (
        <div className="c-card-foot c-rbar" role="group" aria-label="Review">
          <span className="c-meta">{drafts.length > 0
            ? <><b className="c-lc-count">{drafts.length} comment{drafts.length === 1 ? '' : 's'}</b> ready to send</>
            : 'Ready for review. Return sends it back for another pass.'}</span>
          <span className="c-crow-fill" />
          {(reviewing ? (drafts.length > 0 ? ['Return for another pass'] as const : ['Return for another pass', 'Accept'] as const) : []).map((label) => (
            <Button variant={label === 'Accept' ? 'filled' : 'subtle'} key={label} type="button"  disabled={!onReview}
              aria-describedby={onReview ? undefined : why} data-tip={onReview ? undefined : NOT_CONNECTED}
              onClick={() => onReview?.(label === 'Accept')}>{label}</Button>
          ))}
          {drafts.length > 0 && <Button variant="filled" type="button" disabled={!onSendComments || sendingComments} onClick={onSendComments}>Send {drafts.length} to the agent</Button>}
          {!onReview && <span id={why} className="c-sr">{NOT_CONNECTED}</span>}
        </div>
      );

  return (
    <div className="c-review-wrap">
      {files.length === 0 ? (
        <>
          {/* The engine's totals can arrive before the session is read; then say so rather than contradict them. */}
          <p className="c-empty c-review-empty">{applied ? `${applied}. Their diffs have not been read yet.` : 'No verified edits in this task yet.'}</p>
          {reviewBar}
        </>
      ) : (
        <div className="c-review">
          <div className="c-rfiles">
            <h2 className="c-rfiles-sub">Files</h2>
            <ul className="c-palette-list" role="listbox" aria-label="Changed files" tabIndex={0} aria-activedescendant={`${why}-f${at}`}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
                else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
              }}>
              {files.map((f, i) => (
                <li key={f.path} id={`${why}-f${i}`} role="option" aria-selected={i === at} className="c-rf" onClick={() => setPicked(i)}>
                  <FileRow status={f.status} path={f.path} added={f.added} removed={f.removed} />
                </li>
              ))}
            </ul>
            {applied && <p className="c-meta">{applied}</p>}
            {onAddComment && lines.length > 0 && <p className="c-rfiles-note">Click any line to comment. Your comments go to the agent when you send them.</p>}
          </div>
          <div className="c-rcol">
            <div className="c-rmain">
              <div className="c-rhead">
                <h3><bdi>{file.path}</bdi></h3>
                {branch && <span className="c-chip"><GitBranch size={13} aria-hidden="true" />{branch}</span>}
                {file.edits.length > 1 && <span className="c-meta">{file.edits.length} edits</span>}
              </div>
              <div className="c-rdiff">
                {file.edits.map((d, i) => <ReviewDiff key={i} file={d} below={below}
                  onSelect={onAddComment ? (line) => { setAnchor({ path: file.path, oldLine: line.old, newLine: line.new, lineText: line.text }); setCommentText(''); } : undefined} />)}
              </div>
              {stray.length > 0 && <div className="c-lc-stray" aria-label="Comments on lines no longer in this diff">{stray.map((c) => <CommentBox key={c.id} comment={c} onDelete={onDeleteComment} busy={sendingComments} where />)}</div>}
              {file.uncaptured > 0 && (
                <p className="c-meta">
                  {file.uncaptured === 1 ? 'Verified edit. Its patch was not captured.' : `${file.uncaptured} verified edits. Their patches were not captured.`}
                </p>
              )}
            </div>
            {reviewBar}
          </div>
        </div>
      )}
    </div>
  );
}

function ReviewDiff({ file, onSelect, below }: { file: DiffFile; onSelect?: (line: DiffLine) => void; below?: (line: DiffLine) => ReactNode }) {
  const tokens = useDiffHighlight(file);
  return <div className="c-diff" role="table" aria-label={`Diff of ${file.path}`}>
    {file.lines.map((line, index) => <Fragment key={index}><div role="row" className={`c-diff-line c-diff-${line.kind}`} data-kind={line.kind}>
      <span role="cell" className="c-diff-n">{line.old ?? ''}</span><span role="cell" className="c-diff-n">{line.new ?? ''}</span>
      <span role="cell" className="c-diff-sign">{line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ''}</span>
      <span role="cell" className="c-diff-text">{lineText(tokens?.[index], line.text)}{onSelect && <Button variant="default" type="button" aria-label={`Comment on ${line.new != null ? `new line ${line.new}` : `old line ${line.old}`}`} onClick={() => onSelect(line)}>+</Button>}</span>
    </div>{below?.(line)}</Fragment>)}
  </div>;
}

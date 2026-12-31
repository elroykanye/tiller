'use client';
// Add project: a folder (typed, or chosen with the desktop's native folder picker), and the optional check and setup
// commands the register route takes. The engine answers with the new project's id.
import { useRef, useState, type FormEvent } from 'react';
import { request } from '../../lib/runner';
import { isNativeDesktop } from '../../lib/desktop-origin';
import { Button } from '@mantine/core';

export function AddProjectForm({ onAdded, onCancel }: { onAdded: (id: string) => void; onCancel: () => void }) {
  const [path, setPath] = useState('');
  const [check, setCheck] = useState('');
  const [setup, setSetup] = useState('');
  const [busy, setBusy] = useState<'browse' | 'add' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [added, setAdded] = useState<{ id: string; warning: string } | null>(null);
  const pending = useRef(false);
  const desktop = isNativeDesktop();

  const browse = async () => {
    if (pending.current) return;
    pending.current = true; setBusy('browse'); setProblem(null);
    try {
      const picked = await request<{ path?: string }>('desktop/pick-folder', {}, { 'x-tiller-desktop': 'pick-folder' });
      if (picked.path) setPath(picked.path);
    } catch (e) { setProblem(e instanceof Error ? e.message : String(e)); }
    finally { pending.current = false; setBusy(null); }
  };

  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!path.trim() || added || pending.current) return;
    pending.current = true; setBusy('add'); setProblem(null);
    try {
      const { id, recordsWarning } = await request<{ id: string; recordsWarning?: string | null }>('projects', {
        path: path.trim(), check: check.trim() || undefined, verification_setup: setup.trim() || undefined,
      });
      if (recordsWarning) { setAdded({ id, warning: recordsWarning }); pending.current = false; setBusy(null); }
      else onAdded(id);
    } catch (e) { setProblem(e instanceof Error ? e.message : String(e)); pending.current = false; setBusy(null); }
  };

  return (
    <form className="c-add-project" onSubmit={(e) => void add(e)}>
      {added ? <>
        <p role="alert" className="c-meta">Project added, but Tiller could not prepare its project records: {added.warning}. Check the project records location and folder access.</p>
        <div className="c-sheet-foot"><Button variant="filled" type="button" onClick={() => onAdded(added.id)}>Open project</Button></div>
      </> : <>
      <label className="c-label" htmlFor="c-project-folder">Project folder</label>
      <div className="c-crow">
        <input id="c-project-folder" className="c-field" value={path} placeholder="Choose or enter a folder" autoComplete="off"
          onChange={(e) => setPath(e.target.value)} />
        {desktop && <Button variant="default" type="button" disabled={busy !== null} onClick={() => void browse()}>{busy === 'browse' ? 'Choosing…' : 'Browse'}</Button>}
      </div>
      {/* Each note is its field's description, in plain case under the label (sweep D2: it ran into the capitals). */}
      <label className="c-label" htmlFor="c-project-check">Check command</label>
      <span id="c-project-check-hint" className="c-hint">Optional. Used when Tiller runs the project check.</span>
      <input id="c-project-check" className="c-field" value={check} placeholder="npm test" autoComplete="off" aria-describedby="c-project-check-hint"
        onChange={(e) => setCheck(e.target.value)} />
      <label className="c-label" htmlFor="c-project-setup">Setup command</label>
      <span id="c-project-setup-hint" className="c-hint">Optional. Runs before the project check in its verification environment.</span>
      <input id="c-project-setup" className="c-field" value={setup} placeholder="npm ci" autoComplete="off" aria-describedby="c-project-setup-hint"
        onChange={(e) => setSetup(e.target.value)} />
      {problem && <p className="c-meta" role="alert">{problem}</p>}
      <div className="c-sheet-foot">
        <Button variant="default" type="button" onClick={onCancel}>Cancel</Button>
        <Button variant="filled" type="submit" disabled={!path.trim() || busy !== null}>{busy === 'add' ? 'Adding…' : 'Add project'}</Button>
      </div>
      </>}
    </form>
  );
}

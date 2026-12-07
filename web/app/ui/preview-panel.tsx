'use client';
// Preview (prototype panel-preview): the task's dev server, shown in the side panel. The prototype has the engine start a
// dev server per worktree on its own port; the engine does not do that yet, so you enter the address of a server you run.
// Only this computer's own addresses (localhost, 127.0.0.1, [::1]) are shown, in a sandboxed frame that cannot navigate
// Tiller. Clicking an element to send it to the chat needs the engine to read the page, so that button says why it waits.
import { useState, type FormEvent } from 'react';
import { Button } from '@mantine/core';

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The address as a URL on this computer, or null. "localhost:3000/x" is read as http://localhost:3000/x. */
export function localUrl(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !LOCAL.has(url.hostname) || url.username || url.password) return null;
    return url.href;
  } catch { return null; }
}

export function PreviewPanel() {
  const [address, setAddress] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const open = (e: FormEvent) => {
    e.preventDefault();
    const url = localUrl(address);
    if (!url) { setProblem('Preview shows pages on this computer only, such as localhost:3000.'); setShown(null); return; }
    setProblem(null); setShown(url);
  };
  return (
    <div className="c-preview">
      <form className="c-preview-bar" onSubmit={open}>
        <input className="c-field" aria-label="Preview address" placeholder="localhost:3000" value={address} autoComplete="off"
          aria-describedby="c-preview-why" onChange={(e) => setAddress(e.target.value)} />
        <Button variant="default" size="compact-sm" type="submit" disabled={!address.trim()}>Show</Button>
      </form>
      {problem && <p className="c-meta" role="alert">{problem}</p>}
      {shown
        ? <iframe className="c-preview-frame" aria-label={`Preview of ${shown}`} src={shown} sandbox="allow-scripts allow-same-origin allow-forms" referrerPolicy="no-referrer" />
        : <div className="c-preview-empty c-meta">No page shown yet.</div>}
      <p id="c-preview-why" className="c-meta">Tiller does not start a dev server for each worktree yet, so enter the address of one you run on this computer.</p>
      <Button variant="default" size="compact-sm" type="button" disabled aria-describedby="c-preview-pick-why">Send an element to the chat</Button>
      <p id="c-preview-pick-why" className="c-meta">Clicking an element to send it to the chat as context is not possible yet: the engine cannot read the page.</p>
    </div>
  );
}

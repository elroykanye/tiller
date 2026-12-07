'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';

type Preview = { token: string; projects: number; chats: number; runs: number };

export function BackupSettings() {
  const [native, setNative] = useState(false);
  useEffect(() => setNative(window.location.protocol === 'tiller:'), []);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const run = async (action: () => Promise<void>) => {
    setBusy(true); setError(null); setResult(null);
    try { await action(); } catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); }
  };
  const choose = (file: File | undefined) => {
    setPreview(null);
    if (!file) return;
    void run(async () => {
      const response = await fetch('/api/workspace/backup/preview', { method: 'POST', body: file });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || 'Could not read the backup.');
      setPreview(payload as Preview);
    });
  };
  const chooseNative = () => void run(async () => {
    setPreview(null);
    const payload = await request<Preview & { cancelled?: boolean }>('desktop/import-workspace', {}, { 'x-tiller-desktop': 'import-workspace' });
    if (!payload.cancelled) setPreview(payload);
  });
  const exportBackup = () => void run(async () => {
    if (native) {
      await request('desktop/export-workspace', {}, { 'x-tiller-desktop': 'export-workspace' });
      return;
    }
    const response = await fetch('/api/workspace/backup');
    if (!response.ok) throw new Error('Could not export the workspace backup.');
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = 'tiller-workspace.json'; anchor.click();
    URL.revokeObjectURL(url);
  });
  const confirm = () => void run(async () => {
    if (!preview) return;
    const response = await request<{ imported: boolean; unlocated: number }>('workspace/backup/confirm', { token: preview.token });
    setPreview(null);
    setResult(`Import finished. ${response.unlocated} project folders need to be located.`);
  });
  return <section aria-label="Workspace backup">
    <h2 className="c-group-label">Workspace backup</h2>
    <p className="c-meta">This backup contains portable project records, chats and runs. Pi native history, notebooks, schedules, connector configuration and project files are not included.</p>
    <Button variant="default" type="button" disabled={busy} onClick={exportBackup}>Export backup</Button>
    {native
      ? <Button variant="default" type="button" disabled={busy} onClick={chooseNative}>Choose backup</Button>
      : <label>Choose a Tiller backup <input type="file" accept="application/json,.json" disabled={busy} onChange={(event) => choose(event.target.files?.[0])} /></label>}
    {preview && <div><p>{preview.projects} projects, {preview.chats} chats, {preview.runs} runs ready to import.</p>
      <Button variant="default" type="button" disabled={busy} onClick={confirm}>Import backup</Button>
      <Button variant="default" type="button" onClick={() => setPreview(null)}>Cancel</Button></div>}
    {error && <p role="alert" className="c-meta">{error}</p>}{result && <p role="status" className="c-meta">{result}</p>}
  </section>;
}

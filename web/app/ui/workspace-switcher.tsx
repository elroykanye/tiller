'use client';

import { useCallback, useEffect, useState } from 'react';
export type WorkspaceKind = 'developer' | 'student' | 'researcher';
const key = 'tiller.workspace';

export function useWorkspacePreference(): [WorkspaceKind, (value: WorkspaceKind) => void] {
  const [workspace, setWorkspace] = useState<WorkspaceKind>('developer');
  useEffect(() => {
    try { const value = localStorage.getItem(key); if (value === 'student' || value === 'researcher' || value === 'developer') setWorkspace(value); }
    catch { /* The current window can still switch workspaces. */ }
  }, []);
  const choose = useCallback((value: WorkspaceKind) => {
    setWorkspace(value);
    try { localStorage.setItem(key, value); } catch { /* The choice still applies in this window. */ }
  }, []);
  return [workspace, choose];
}

export function WorkspaceSwitcher({ value, onChange }: { value: WorkspaceKind; onChange: (value: WorkspaceKind) => void }) {
  return <label><span className="c-sr">Workspace</span><select className="c-field" aria-label="Workspace" value={value} onChange={(event) => onChange(event.target.value as WorkspaceKind)}>
    <option value="developer">Developer</option><option value="student">Student</option><option value="researcher">Researcher</option>
  </select></label>;
}

'use client';

import { ChoiceMenu } from './choice-menu';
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

const DESKS: { value: WorkspaceKind; label: string }[] = [{ value: 'developer', label: 'Developer' }, { value: 'student', label: 'Student' }, { value: 'researcher', label: 'Researcher' }];

// A themed menu like the project chip (sweep M1, D6): a native select opened a GTK list, white and blue in the system font.
export function WorkspaceSwitcher({ value, onChange }: { value: WorkspaceKind; onChange: (value: WorkspaceKind) => void }) {
  return <ChoiceMenu label="Workspace" value={value} onChange={onChange} groups={[{ options: DESKS }]} />;
}

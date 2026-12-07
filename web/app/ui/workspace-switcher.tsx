'use client';

import { NativeSelect } from '@mantine/core';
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

// One select at the theme's control height; its accessible name is its aria-label, so no hidden label sits beside it.
export function WorkspaceSwitcher({ value, onChange }: { value: WorkspaceKind; onChange: (value: WorkspaceKind) => void }) {
  return <NativeSelect aria-label="Workspace" value={value} onChange={(event) => onChange(event.currentTarget.value as WorkspaceKind)}
    data={[{ value: 'developer', label: 'Developer' }, { value: 'student', label: 'Student' }, { value: 'researcher', label: 'Researcher' }]} />;
}

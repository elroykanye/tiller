'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { StudentDesk } from './student-desk';
import { ResearchDesk } from './research-desk';
import { WorkspaceSwitcher, useWorkspacePreference, type WorkspaceKind } from './workspace-switcher';

/** Keeps opened desks mounted so switching views does not discard in-progress input. */
export function WorkspaceShell({ project, developer }: { project: string | null; developer: ReactNode }) {
  const [workspace, choose] = useWorkspacePreference();
  const [visited, setVisited] = useState<{ project: string; workspace: WorkspaceKind }[]>([]);
  useEffect(() => {
    if (!project || workspace === 'developer') return;
    setVisited((current) => current.some((item) => item.project === project && item.workspace === workspace) ? current : [...current, { project, workspace }]);
  }, [project, workspace]);
  return <section aria-label="Tiller workspaces">
    <WorkspaceSwitcher value={workspace} onChange={choose} />
    <div hidden={workspace !== 'developer'}>{developer}</div>
    {!project && workspace !== 'developer' && <p className="c-empty">Open a project to use {workspace === 'student' ? 'study' : 'research'} tools.</p>}
    {visited.map((item) => <div key={`${item.workspace}:${item.project}`} hidden={workspace !== item.workspace || project !== item.project}>
      {item.workspace === 'student' ? <StudentDesk project={item.project} /> : <ResearchDesk project={item.project} />}
    </div>)}
  </section>;
}

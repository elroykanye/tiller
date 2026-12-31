'use client';
// The app: the frame on the open or last project, or the empty state with Add project when there is none. Picking or
// adding a project switches in place and is remembered for the next start.
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Project, Workspace } from '../../lib/runner';
import { CalmFrame, type ProjectChoice } from './frame';
import { ChatDraftProvider } from './chat-drafts';
import { SELECTION_KEY, resolveProject } from './home';
import { LiveCalm } from './live-calm';
import type { TeamsClient } from './teams-client';

async function readStateProjects(): Promise<Project[]> {
  const reply = await fetch('/api/state');
  if (!reply.ok) throw new Error(`The engine returned HTTP ${reply.status}.`);
  return ((await reply.json()) as Workspace).projects ?? [];
}

/** A folder the engine made for a lane (crates/server/src/project.rs agent_worktree), not a project the person added. */
const LANE_WORKTREE = /(^|\/)tiller-worktree-[^/]+\/?$/;

/** The projects the project menu offers: not archived, and not a lane's own worktree unless it is the one open now (sweep
 *  M2/D1: "pi-workbench-int · Build" read as a project to switch to). */
export function menuProjects(projects: Project[], current: string | null): { id: string; name: string }[] {
  return projects.filter((p) => !p.archived && (p.id === current || !LANE_WORKTREE.test(p.root))).map((p) => ({ id: p.id, name: p.name }));
}

const NO_PROJECT = { sample: false, project: '', tasks: [], spendToday: '' };

function remember(id: string) {
  try { localStorage.setItem(SELECTION_KEY, JSON.stringify({ project: id })); } catch { /* the pick still applies now */ }
  const url = new URL(window.location.href);
  url.searchParams.set('project', id);
  window.history.replaceState(null, '', url);
}

export function CalmHome({ readProjects = readStateProjects, search, selection, client, pollMs }: {
  readProjects?: () => Promise<Project[]>; search: string; selection: string | null; client?: TeamsClient; pollMs?: number;
}) {
  const [read, setRead] = useState<{ projects: Project[]; project: string | null } | { error: string } | null>(null);
  const load = useCallback((choose?: string) => {
    readProjects()
      .then((projects) => setRead({ projects, project: choose && projects.some((p) => p.id === choose) ? choose : resolveProject(search, selection, projects) }))
      .catch((e: unknown) => setRead({ error: e instanceof Error ? e.message : String(e) }));
  }, [readProjects, search, selection]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    let live = true;
    let latest = 0;
    const refreshProjects = () => {
      const request = ++latest;
      void readProjects().then((projects) => { if (live && request === latest) setRead((previous) => {
        const current = previous && 'project' in previous ? previous.project : null;
        return { projects, project: current === null || projects.some((item) => item.id === current && !item.archived)
          ? current : resolveProject(search, selection, projects) };
      }); }).catch((error: unknown) => { if (live && request === latest) setRead((previous) => previous && 'project' in previous
        ? previous : { error: error instanceof Error ? error.message : String(error) }); });
    };
    window.addEventListener('tiller:projects-changed', refreshProjects);
    return () => { live = false; window.removeEventListener('tiller:projects-changed', refreshProjects); };
  }, [readProjects, search, selection]);

  const choice = useMemo<ProjectChoice | undefined>(() => {
    if (!read || 'error' in read) return undefined;
    return {
      list: menuProjects(read.projects, read.project),
      current: read.project,
      pick: (id) => { remember(id); setRead({ ...read, project: id }); },
      added: (id) => { remember(id); load(id); },
    };
  }, [read, load]);

  const empty = !read ? { title: 'Reading your projects…' }
    : 'error' in read ? { title: 'Projects can’t be read', detail: read.error, onRetry: () => load() }
    : { title: 'No project yet', detail: 'Add a project folder to start a task or a team.', addProject: true };
  // The project view remounts on switch, but an accepted send can still finish after that.
  return <ChatDraftProvider>
    {read && 'project' in read
      ? <LiveCalm key={read.project ?? 'no-project'} project={read.project ?? ''} client={client} pollMs={pollMs} projects={choice} />
      : <CalmFrame workspace={NO_PROJECT} empty={empty} projects={choice} />}
  </ChatDraftProvider>;
}

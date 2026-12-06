'use client';
// The desktop's main screen: Calm on the open or last project, Calm's empty state with Add project when there is none,
// and every classic surface Calm does not cover yet in the command menu.
import { useEffect, useState } from 'react';
import type { Project, Workspace } from '../workspace';
import { CalmFrame } from './frame';
import { CLASSIC_LINKS, resolveProject } from './home';
import { LiveCalm } from './live-calm';
import type { TeamsClient } from './teams-client';

async function readStateProjects(): Promise<Project[]> {
  const reply = await fetch('/api/state');
  if (!reply.ok) throw new Error(`The engine returned HTTP ${reply.status}.`);
  return ((await reply.json()) as Workspace).projects ?? [];
}

const NO_PROJECT = { sample: false, project: '', tasks: [], spendToday: '' };
const FULL = { label: 'Open the full workspace', href: '/classic' };

export function CalmHome({ readProjects = readStateProjects, search, selection, client, pollMs, navigate }: {
  readProjects?: () => Promise<Project[]>; search: string; selection: string | null;
  client?: TeamsClient; pollMs?: number; navigate?: (href: string) => void;
}) {
  const [read, setRead] = useState<{ project: string | null } | { error: string } | null>(null);
  useEffect(() => {
    let live = true;
    readProjects()
      .then((projects) => { if (live) setRead({ project: resolveProject(search, selection, projects) }); })
      .catch((e: unknown) => { if (live) setRead({ error: e instanceof Error ? e.message : String(e) }); });
    return () => { live = false; };
  }, [readProjects, search, selection]);

  if (read && 'project' in read && read.project) {
    return <LiveCalm project={read.project} client={client} pollMs={pollMs} links={CLASSIC_LINKS} navigate={navigate} />;
  }
  const empty = !read ? { title: 'Reading your projects…' }
    : 'error' in read ? { title: 'Projects can’t be read', detail: read.error, links: [FULL] }
    : { title: 'No project yet', detail: 'Add a project folder to start a task or a team.',
      links: [{ label: 'Add project', href: '/classic?add=project', primary: true }, FULL] };
  return <CalmFrame workspace={NO_PROJECT} empty={empty} links={CLASSIC_LINKS} navigate={navigate} />;
}

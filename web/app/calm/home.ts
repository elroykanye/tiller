// Calm is the main screen (Elroy, 6 Dec 20:00Z). Which project it opens, and the classic surfaces it does not cover yet,
// each one command away at /classic.
import type { Project } from '../workspace';

/** ?project= when it names a live project, else the classic workspace's last selection, else the newest live project. */
export function resolveProject(search: string, selection: string | null, projects: Project[]): string | null {
  const live = projects.filter((p) => !p.archived);
  const known = (id: unknown): id is string => typeof id === 'string' && live.some((p) => p.id === id);
  const asked = new URLSearchParams(search).get('project');
  if (known(asked)) return asked;
  try {
    const saved = selection ? (JSON.parse(selection) as { project?: unknown })?.project : undefined;
    if (known(saved)) return saved;
  } catch { /* an unreadable selection is the same as none */ }
  return live.at(-1)?.id ?? null;
}

export const CLASSIC_PANELS = ['command-center', 'integrations', 'connectors', 'inbox', 'outbox', 'artifacts',
  'session-directory', 'run-directory', 'continuity', 'settings'] as const;
export type ClassicPanel = typeof CLASSIC_PANELS[number];
export const CLASSIC_ROLES = ['Developer', 'Student', 'Researcher'] as const;

export const CLASSIC_LINKS: { id: string; label: string; hint: string; href: string }[] = [
  { id: 'classic', label: 'Open the full workspace', hint: 'Classic', href: '/classic' },
  ...CLASSIC_ROLES.map((r) => ({ id: `role:${r}`, label: `${r} desk`, hint: 'Classic', href: `/classic?role=${r}` })),
  ...([['command-center', 'Command Center'], ['integrations', 'Integrations'], ['connectors', 'Connectors'], ['inbox', 'Inbox'],
    ['outbox', 'Outbox'], ['artifacts', 'Artifacts'], ['session-directory', 'Session directory'], ['run-directory', 'Run directory'],
    ['continuity', 'Continuity'], ['settings', 'Full settings']] as const)
    .map(([panel, label]) => ({ id: `panel:${panel}`, label, hint: 'Classic', href: `/classic?panel=${panel}` })),
];

/** What a link into the classic workspace asked for; anything unknown is ignored. */
export function classicEntry(search: string): { panel?: ClassicPanel; role?: typeof CLASSIC_ROLES[number]; addProject?: true } {
  const q = new URLSearchParams(search);
  const panel = q.get('panel');
  const role = q.get('role');
  return {
    ...(CLASSIC_PANELS.includes(panel as ClassicPanel) ? { panel: panel as ClassicPanel } : {}),
    ...(CLASSIC_ROLES.includes(role as typeof CLASSIC_ROLES[number]) ? { role: role as typeof CLASSIC_ROLES[number] } : {}),
    ...(q.get('add') === 'project' ? { addProject: true as const } : {}),
  };
}

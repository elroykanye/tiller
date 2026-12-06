// Which project the app opens: the one named in ?project=, else the last one picked, else the newest live project.
import type { Project } from '../../lib/runner';

export const SELECTION_KEY = 'tiller.selection';

/** ?project= when it names a live project, else the saved selection, else the newest live project. */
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

// Sample data for the Calm frame until the engine's typed contract (web/lib/teams-api.ts) lands. Labelled "Sample data" on
// screen wherever it is shown. These shapes are the frame's own view model, not the engine contract.

export type TaskState = 'idle' | 'needs' | 'running' | 'review' | 'done' | 'queued' | 'backlog' | 'blocked' | 'paused' | 'stopped';

export interface CalmTask {
  /** The chat behind a solo task or a loose chat: the engine names that chat, not the task, when a tool asks. */
  chatId?: string;
  id: string;
  title: string;
  state: TaskState;
  /** The muted second line: what the task is doing or waiting for. */
  note: string;
  project: string;
  lane: string | null;
  /** The team the task belongs to; absent or null for a chat outside any team (the chats home lists only those). */
  team?: string | null;
  added?: number;
  removed?: number;
  /** Distinct paths with applied edits, when the engine measured them. */
  files?: number;
  /** Git branch observed at settlement; null when unknown, never made up from the task id. */
  branch?: string | null;
  /** Where the task's lane runs (its environment's label, e.g. worktree); null when the engine does not say. */
  where?: string | null;
  /** The lane's model as the Board names it (team-model laneModelName); absent for a task with no lane. */
  laneModel?: string;
  /** The project Code reads for this task: a lane's own worktree (sweep T10). Absent means the task's project. */
  codeProject?: string | null;
  /** The checkpoint entry a review is shown for; review_task passes it so a stale review is refused. */
  checkpointEntry?: string | null;
}

export interface CalmWorkspace {
  sample: boolean;
  project: string;
  tasks: CalmTask[];
  spendToday: string;
  /** The measured team token budget behind spendToday, for the title-bar meter; absent or null when not measured. */
  budget?: { used: number; limit: number; estimated: boolean } | null;
}

export const sampleWorkspace: CalmWorkspace = {
  sample: true,
  project: 'pi-workbench',
  spendToday: '$4.12',
  tasks: [
    { id: 'restore', title: 'Fix session restore', state: 'needs', note: 'Waiting: apply edit to session.rs', project: 'pi-workbench', lane: 'Platform', added: 5, removed: 1 },
    { id: 'cal', title: 'Calendar export', state: 'needs', note: 'Allow npm install ics?', project: 'pi-workbench', lane: 'Frontend', added: 12, removed: 0 },
    { id: 'tests', title: 'Write restore tests', state: 'running', note: 'Docker · turn 2', project: 'pi-workbench', lane: 'Platform', added: 90, removed: 2 },
    { id: 'rev-icon', title: 'Review: Desktop icon fallback', state: 'running', note: 'reading the diff', project: 'pi-workbench', lane: 'Review' },
    { id: 'icon', title: 'Desktop icon fallback', state: 'review', note: 'review agent left 2 notes', project: 'pi-workbench', lane: 'Review', added: 31, removed: 4 },
    { id: 'term', title: 'Terminal tab title', state: 'review', note: 'ready since 14:20', project: 'admin-frontend', lane: 'Frontend', added: 9, removed: 3 },
    { id: 'png', title: 'Bundle PNG icon', state: 'done', note: 'merged today', project: 'pi-workbench', lane: 'Platform' },
    { id: 'explain', title: 'Explain the restore flow', state: 'done', note: 'Solo · Completed', project: 'pi-workbench', lane: null },
    { id: 'docs', title: 'Install guide for Fedora', state: 'queued', note: 'in the team backlog', project: 'docs-site', lane: null, team: 'release' },
  ],
};

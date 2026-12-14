// Sweep M2/D1: the project menu listed each lane's own worktree ("pi-workbench-int · Build") as a project to switch to.
// A lane's worktree is an engine-made folder (crates/server/src/project.rs agent_worktree: tiller-worktree-*), not a
// project the person added, so the menu leaves it out unless it is the project open now.
import { describe, expect, it } from 'vitest';
import { menuProjects } from './home-page';
import type { Project } from '../../lib/runner';

const project = (id: string, name: string, root: string, archived = false): Project => ({ id, name, root, check: '', archived });
const all = [
  project('p', 'pi-workbench-int', '/home/e/Dev/pi-workbench-int'),
  project('b', 'pi-workbench-int · Build', '/home/e/Dev/preview/tiller-worktree-sguPCT'),
  project('r', 'pi-workbench-int · Review', '/home/e/Dev/preview/tiller-worktree-mume1z/'),
  project('old', 'old', '/home/e/old', true),
  project('t', 'tiller-worktree-notes', '/home/e/Dev/tiller-worktree-notes/docs'),
];

describe('the projects the menu offers', () => {
  it('leaves out lane worktrees and archived projects', () => {
    expect(menuProjects(all, 'p')).toEqual([{ id: 'p', name: 'pi-workbench-int' }, { id: 't', name: 'tiller-worktree-notes' }]);
  });
  it('keeps a lane worktree that is open now, so the chip still names it', () => {
    expect(menuProjects(all, 'b').map((p) => p.id)).toEqual(['p', 'b', 't']);
  });
});

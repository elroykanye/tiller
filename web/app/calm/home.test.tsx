// The desktop opens on Calm (Elroy, 6 Dec 20:00Z): the project comes from ?project=, else the one open last in the
// classic workspace, else the newest live project; with none, Calm's empty state offers Add project. Every classic
// surface Calm does not cover yet stays one command away.
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Project } from '../workspace';
import { CLASSIC_LINKS, classicEntry, resolveProject } from './home';
import { CalmHome } from './home-page';
import { mockSnapshot } from './teams-mock';
import type { TeamsClient } from './teams-client';

const p = (id: string, archived = false): Project => ({ id, name: id, root: `/work/${id}`, check: '', archived });

describe('which project Calm opens', () => {
  const projects = [p('a'), p('b'), p('old', true)];
  it('takes ?project= first, when it names a known project', () => {
    expect(resolveProject('?project=b', JSON.stringify({ project: 'a' }), projects)).toBe('b');
  });
  it('then the project open last in the classic workspace', () => {
    expect(resolveProject('', JSON.stringify({ project: 'a' }), projects)).toBe('a');
  });
  it('then the newest live project, skipping archived and unknown ones', () => {
    expect(resolveProject('?project=gone', JSON.stringify({ project: 'old' }), projects)).toBe('b');
    expect(resolveProject('', 'not json', projects)).toBe('b');
  });
  it('and none when there is no live project', () => {
    expect(resolveProject('', null, [p('old', true)])).toBeNull();
    expect(resolveProject('', null, [])).toBeNull();
  });
});

describe('the classic surfaces stay reachable', () => {
  it('lists the desks, Command Center, integrations, connectors and the full workspace', () => {
    expect(CLASSIC_LINKS.map((l) => l.label)).toEqual([
      'Open the full workspace', 'Developer desk', 'Student desk', 'Researcher desk', 'Command Center', 'Integrations',
      'Connectors', 'Inbox', 'Outbox', 'Artifacts', 'Session directory', 'Run directory', 'Continuity', 'Full settings',
    ]);
    for (const l of CLASSIC_LINKS) expect(l.href.startsWith('/classic')).toBe(true);
  });
  it('the classic workspace reads the requested panel, desk or Add project, and ignores anything else', () => {
    expect(classicEntry('?panel=command-center')).toEqual({ panel: 'command-center' });
    expect(classicEntry('?role=Student')).toEqual({ role: 'Student' });
    expect(classicEntry('?add=project')).toEqual({ addProject: true });
    expect(classicEntry('?panel=rm-rf&role=Hacker')).toEqual({});
    expect(classicEntry('')).toEqual({});
  });
});

const client = (): TeamsClient => ({
  snapshot: vi.fn(async () => mockSnapshot),
  session: vi.fn(async (_p: string, s: string) => ({ version: 1 as const, session: s, revision: 'r', state: 'idle' as const, owner: null, context: null, approvals: [], held: [], entries: [] })),
  command: vi.fn(), input: vi.fn(), stop: vi.fn(), answerEdit: vi.fn(),
});

describe('the Calm home page', () => {
  it('opens Calm on the resolved project and reads that project from the engine', async () => {
    const c = client();
    render(<CalmHome readProjects={async () => [p('a'), p('b')]} search="" selection={JSON.stringify({ project: 'a' })} client={c} pollMs={0} />);
    await waitFor(() => expect(c.snapshot).toHaveBeenCalledWith('a'));
    expect(screen.getByRole('button', { name: 'Project a' })).toBeInTheDocument();
  });

  it('opens the newest project when nothing was open before', async () => {
    const c = client();
    render(<CalmHome readProjects={async () => [p('a'), p('b')]} search="" selection={null} client={c} pollMs={0} />);
    await waitFor(() => expect(c.snapshot).toHaveBeenCalledWith('b'));
    expect(c.snapshot).not.toHaveBeenCalledWith('a');
  });

  it('with no project shows the empty state with Add project and the full workspace', async () => {
    const navigate = vi.fn();
    const user = userEvent.setup();
    render(<CalmHome readProjects={async () => []} search="" selection={null} client={client()} pollMs={0} navigate={navigate} />);
    const main = await screen.findByRole('main');
    await waitFor(() => expect(within(main).getByRole('heading', { name: 'No project yet' })).toBeInTheDocument());
    await user.click(within(main).getByRole('button', { name: 'Add project' }));
    expect(navigate).toHaveBeenLastCalledWith('/classic?add=project');
    await user.click(within(main).getByRole('button', { name: 'Open the full workspace' }));
    expect(navigate).toHaveBeenLastCalledWith('/classic');
  });

  it('says so when the project list cannot be read, and still links the full workspace', async () => {
    render(<CalmHome readProjects={async () => { throw new Error('The engine returned HTTP 500.'); }} search="" selection={null} client={client()} pollMs={0} />);
    const main = await screen.findByRole('main');
    await waitFor(() => expect(within(main).getByRole('heading', { name: 'Projects can’t be read' })).toBeInTheDocument());
    expect(main).toHaveTextContent('The engine returned HTTP 500.');
    expect(within(main).getByRole('button', { name: 'Open the full workspace' })).toBeInTheDocument();
  });

  it('offers every classic surface in the command menu (Ctrl K)', async () => {
    const navigate = vi.fn();
    const user = userEvent.setup();
    render(<CalmHome readProjects={async () => []} search="" selection={null} client={client()} pollMs={0} navigate={navigate} />);
    await screen.findByRole('heading', { name: 'No project yet' });
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('Command Center{Enter}');
    expect(navigate).toHaveBeenCalledWith('/classic?panel=command-center');
  });
});

describe('with no project yet', () => {
  it('New task is disabled and says why, Ctrl N does nothing, and the project chip says Choose project', async () => {
    const user = userEvent.setup();
    render(<CalmHome readProjects={async () => []} search="" selection={null} client={client()} pollMs={0} />);
    await screen.findByRole('heading', { name: 'No project yet' });
    const add = screen.getByRole('button', { name: /^New task/ });
    expect(add).toBeDisabled();
    expect(add).toHaveAccessibleDescription('Add a project first.');
    await user.keyboard('{Control>}n{/Control}');
    expect(screen.queryByRole('dialog', { name: /New task/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose project' })).toHaveTextContent('Choose project');
  });
});

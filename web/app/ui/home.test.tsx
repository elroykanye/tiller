// The app opens on the project from ?project=, else the one picked last, else the newest live project. With none it
// lets people chat without a project or add one. Projects are switched in place.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from './test-render';
import userEvent from '@testing-library/user-event';
import type { Project } from '../../lib/runner';
import { SELECTION_KEY, resolveProject } from './home';
import { CalmHome } from './home-page';
import { mockSnapshot } from './teams-mock';
import type { TeamsClient } from './teams-client';

const p = (id: string, archived = false): Project => ({ id, name: `Project ${id.toUpperCase()}`, root: `/work/${id}`, check: '', archived });

describe('which project the app opens', () => {
  const projects = [p('a'), p('b'), p('old', true)];
  it('takes ?project= first, when it names a known project', () => {
    expect(resolveProject('?project=b', JSON.stringify({ project: 'a' }), projects)).toBe('b');
  });
  it('then the project picked last', () => {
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

const client = (): TeamsClient => ({
  snapshot: vi.fn(async () => mockSnapshot),
  session: vi.fn(async (_p: string, s: string) => ({ version: 1 as const, session: s, revision: 'r', state: 'idle' as const, owner: null, context: null, approvals: [], held: [], entries: [] })),
  chats: vi.fn(async () => ({ chats: [], runs: [] })),
  models: vi.fn(async () => ({ gpt: ['gpt-5.6-luna'], claude: [], default_gpt: 'gpt-5.6-luna', default_claude: '' })),
  startChat: vi.fn(async () => ({ chatId: 'loose-chat', runId: null })),
  command: vi.fn(), input: vi.fn(), stop: vi.fn(), answerEdit: vi.fn(),
});

/** The register route: answers with an id, or with the engine's error. */
function registerRoute(reply: { id: string } | { error: string }) {
  const calls: unknown[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url) !== '/api/projects') throw new Error(`unexpected ${String(url)}`);
    calls.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify(reply), { status: 'id' in reply ? 200 : 400 });
  });
  return calls;
}

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); window.history.replaceState(null, '', '/'); });

describe('the app home', () => {
  it('starts a folderless chat when there are no projects', async () => {
    const user = userEvent.setup();
    const c = client();
    render(<CalmHome readProjects={async () => []} search="" selection={null} client={c} pollMs={0} />);
    const box = await screen.findByRole('textbox', { name: 'Start a chat' });
    await waitFor(() => expect(box).toBeEnabled());
    await user.type(box, 'Explain photosynthesis{Enter}');
    await waitFor(() => expect(c.startChat).toHaveBeenCalledWith('Explain photosynthesis', 'GPT', 'allow_all'));
    expect(c.snapshot).not.toHaveBeenCalled();
  });

  it('shows the engine error when folderless chats cannot be read', async () => {
    const c = client();
    vi.mocked(c.chats!).mockRejectedValue(new Error('Could not read chats'));
    render(<CalmHome readProjects={async () => []} search="" selection={null} client={c} pollMs={0} />);
    expect(await screen.findByText('Could not read chats')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Start a chat' })).not.toBeInTheDocument();
  });

  it('refreshes the project chooser after imported history is connected', async () => {
    const user = userEvent.setup();
    let projects: Project[] = [];
    render(<CalmHome readProjects={async () => projects} search="" selection={null} client={client()} pollMs={0} />);
    await screen.findByText(/No project yet/);
    projects = [p('restored')];
    await act(async () => { window.dispatchEvent(new Event('tiller:projects-changed')); });
    await user.click(screen.getByRole('button', { name: /Choose project/ }));
    expect(within(screen.getByRole('menu', { name: 'Projects' })).getByRole('menuitem', { name: 'Project RESTORED' })).toBeInTheDocument();
  });

  it('keeps the current workspace visible if refreshing projects fails', async () => {
    let fail = false;
    render(<CalmHome readProjects={async () => { if (fail) throw new Error('offline'); return []; }} search="" selection={null} client={client()} pollMs={0} />);
    await screen.findByText(/No project yet/);
    fail = true;
    await act(async () => { window.dispatchEvent(new Event('tiller:projects-changed')); });
    expect(screen.getByText(/No project yet/)).toBeInTheDocument();
    expect(screen.queryByText('Projects can’t be read')).not.toBeInTheDocument();
  });
  it('opens the resolved project and reads that project from the engine', async () => {
    const c = client();
    render(<CalmHome readProjects={async () => [p('a'), p('b')]} search="" selection={JSON.stringify({ project: 'a' })} client={c} pollMs={0} />);
    await waitFor(() => expect(c.snapshot).toHaveBeenCalledWith('a'));
    expect(c.snapshot).not.toHaveBeenCalledWith('b');
  });

  it('opens the newest project when nothing was picked before', async () => {
    const c = client();
    render(<CalmHome readProjects={async () => [p('a'), p('b')]} search="" selection={null} client={c} pollMs={0} />);
    await waitFor(() => expect(c.snapshot).toHaveBeenCalledWith('b'));
    expect(c.snapshot).not.toHaveBeenCalledWith('a');
  });

  it('with no project, Add project opens a sheet that registers the folder and opens the new project in place', async () => {
    const user = userEvent.setup();
    const c = client();
    let projects: Project[] = [];
    const calls = registerRoute({ id: 'new' });
    render(<CalmHome readProjects={async () => projects} search="" selection={null} client={c} pollMs={0} />);
    await screen.findByText(/No project yet/);
    const main = screen.getByRole('main');
    expect(within(main).queryByRole('button', { name: 'Open the full workspace' })).not.toBeInTheDocument();
    await user.click(within(main).getByRole('button', { name: 'Add project' }));
    const sheet = screen.getByRole('dialog', { name: 'Add project' });
    expect(within(sheet).getByRole('button', { name: 'Add project' })).toBeDisabled();
    await user.type(within(sheet).getByLabelText('Project folder'), '/work/new');
    await user.type(within(sheet).getByLabelText(/^Check command/), 'npm test');
    projects = [p('new')];
    await user.click(within(sheet).getByRole('button', { name: 'Add project' }));
    expect(calls).toEqual([{ path: '/work/new', check: 'npm test' }]);
    await waitFor(() => expect(c.snapshot).toHaveBeenCalledWith('new'));
    expect(screen.queryByRole('dialog', { name: 'Add project' })).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(SELECTION_KEY) ?? '{}')).toEqual({ project: 'new' });
    expect(window.location.search).toBe('?project=new');
  });

  it('keeps the sheet open with the engine’s reason when the folder is refused', async () => {
    const user = userEvent.setup();
    registerRoute({ error: 'The folder does not exist.' });
    render(<CalmHome readProjects={async () => []} search="" selection={null} client={client()} pollMs={0} />);
    await user.click(await screen.findByRole('button', { name: 'Add project' }));
    const sheet = screen.getByRole('dialog', { name: 'Add project' });
    await user.type(within(sheet).getByLabelText('Project folder'), '/nowhere{Enter}');
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('The folder does not exist.');
    expect(screen.getByRole('dialog', { name: 'Add project' })).toBeInTheDocument();
  });

  it('labels the project chip with the open project’s name, not its id', async () => {
    const c = client();
    render(<CalmHome readProjects={async () => [{ ...p('a'), id: '9db2d0b8-6f53-48e0-958f-ecc5d7bbea25', name: 'repo' }]} search="" selection={null} client={c} pollMs={0} />);
    await waitFor(() => expect(c.snapshot).toHaveBeenCalled());
    const chip = await screen.findByRole('button', { name: 'Project repo' });
    expect(chip).toHaveTextContent('repo');
    expect(chip).not.toHaveTextContent('9db2d0b8');
  });

  it('switches project from the project chip and remembers the pick', async () => {
    const user = userEvent.setup();
    const c = client();
    render(<CalmHome readProjects={async () => [p('a'), p('b')]} search="" selection={JSON.stringify({ project: 'a' })} client={c} pollMs={0} />);
    await waitFor(() => expect(c.snapshot).toHaveBeenCalledWith('a'));
    await user.click(await screen.findByRole('button', { name: /^Project / }));
    const menu = screen.getByRole('menu', { name: 'Projects' });
    expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Project A✓ Open', 'Project B', 'Add project…']);
    await user.click(within(menu).getByRole('menuitem', { name: /Project B/ }));
    await waitFor(() => expect(c.snapshot).toHaveBeenCalledWith('b'));
    expect(JSON.parse(localStorage.getItem(SELECTION_KEY) ?? '{}')).toEqual({ project: 'b' });
  });

  it.each([
    { accepted: true, edit: false, returnEarly: false, expected: '' },
    { accepted: true, edit: true, returnEarly: true, expected: ' plus newer' },
    { accepted: false, edit: false, returnEarly: false, expected: 'Draft' },
  ])('preserves the right draft across a project switch after send (accepted=$accepted, edit=$edit)', async ({ accepted, edit, returnEarly, expected }) => {
    const user = userEvent.setup();
    let finish!: () => void;
    const c = client();
    const sendChat = vi.fn(() => new Promise<object>((resolve, reject) => {
      finish = () => accepted ? resolve({}) : reject(new Error('Send refused'));
    }));
    c.sendChat = sendChat;
    c.chats = async () => ({ runs: [], chats: [
      { id: 'draft-chat', project_id: null, title: 'Draft conversation', model: 'GPT', busy: false, messages: [] },
    ] });
    render(<CalmHome readProjects={async () => [p('a'), p('b')]} search="?project=a" selection={null} client={c} pollMs={0} />);
    const openChat = async () => {
      await waitFor(() => within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Draft conversation/ }));
      await user.click(within(screen.getByRole('navigation', { name: 'Tasks' })).getByRole('button', { name: /Draft conversation/ }));
    };
    const switchProject = async (from: string, to: string) => {
      await user.click(screen.getByRole('button', { name: `Project Project ${from}` }));
      await user.click(within(screen.getByRole('menu', { name: 'Projects' })).getByRole('menuitem', { name: `Project ${to}` }));
      await screen.findByRole('button', { name: `Project Project ${to}` });
    };
    const message = () => screen.getByRole('textbox', { name: 'Message' });
    await openChat();
    await user.type(message(), 'Draft');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(sendChat).toHaveBeenCalledOnce();
    await switchProject('A', 'B');
    if (returnEarly) {
      await switchProject('B', 'A');
      await openChat();
      expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
      await user.click(message());
      await user.keyboard('{Enter}');
      expect(sendChat).toHaveBeenCalledOnce();
      if (edit) await user.type(message(), ' plus newer');
    }
    await act(async () => { finish(); });
    if (!returnEarly) {
      await switchProject('B', 'A');
      await openChat();
    }
    expect(message()).toHaveValue(expected);
    if (!accepted) expect(screen.getByRole('alert')).toHaveTextContent('Delivery not confirmed: Send refused');
  }, 15_000); // Three sends and a project switch: 4.0 to 5.9 s alone under load here, before and after the shell sweep (14 Dec).

  it('offers Add project and the other projects in the command menu (Ctrl K), and nothing outside the app', async () => {
    const user = userEvent.setup();
    const c = client();
    render(<CalmHome readProjects={async () => [p('a'), p('b')]} search="" selection={JSON.stringify({ project: 'a' })} client={c} pollMs={0} />);
    await waitFor(() => expect(c.snapshot).toHaveBeenCalledWith('a'));
    await user.keyboard('{Control>}k{/Control}');
    const results = screen.getByRole('listbox', { name: 'Results' });
    const labels = within(results).getAllByRole('option').map((o) => o.textContent ?? '');
    expect(labels.some((l) => l.startsWith('Add project'))).toBe(true);
    expect(labels.some((l) => l.startsWith('Switch to Project B'))).toBe(true);
    expect(labels.some((l) => l.startsWith('Switch to Project A'))).toBe(false);
    for (const name of ['Developer workspace', 'Student workspace', 'Researcher workspace']) expect(labels.some((l) => l.startsWith(name))).toBe(true);
    expect(labels.some((l) => /Command Center/.test(l))).toBe(false);
    await user.keyboard('Switch to Project B{Enter}');
    await waitFor(() => expect(c.snapshot).toHaveBeenCalledWith('b'));
  });

  it('says so when the project list cannot be read, and Retry reads it again', async () => {
    const user = userEvent.setup();
    let fail = true;
    const read = vi.fn(async () => { if (fail) throw new Error('The engine returned HTTP 500.'); return []; });
    render(<CalmHome readProjects={read} search="" selection={null} client={client()} pollMs={0} />);
    const main = await screen.findByRole('main');
    await waitFor(() => expect(within(main).getByRole('heading', { name: 'Projects can’t be read' })).toBeInTheDocument());
    expect(main).toHaveTextContent('The engine returned HTTP 500.');
    fail = false;
    await user.click(within(main).getByRole('button', { name: 'Retry' }));
    await screen.findByText(/No project yet/);
  });
});

describe('with no project yet', () => {
  it('offers New chat and project selection without an open project', async () => {
    const user = userEvent.setup();
    render(<CalmHome readProjects={async () => []} search="" selection={null} client={client()} pollMs={0} />);
    await screen.findByText(/No project yet/);
    const add = screen.getByRole('button', { name: /^New chat/ });
    expect(add).toBeEnabled();
    await user.keyboard('{Control>}n{/Control}');
    expect(screen.getByRole('textbox', { name: 'Start a chat' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Choose project' })).toHaveTextContent('Choose project');
  });
});

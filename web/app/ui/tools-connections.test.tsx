import { act, fireEvent, render, screen, waitFor, within } from './test-render';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ToolsConnections } from './tools-connections';
import { request } from '../../lib/runner';
import { resetTrackedSettingsSavesForTests } from './tracked-settings-save';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));

beforeEach(() => {
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path === 'connectors') return { servers: { atlas: { name: 'atlas', type: 'http', url: 'https://example.test' } }, defaults: { atlas: ['read'] }, projects: { p1: { atlas: ['search'] } }, sign_in: {} } as never;
    if (path === 'connectors/server/atlas' && (body as { action?: string })?.action === 'inspect') return { state: 'connected', tools: ['read', 'search'] } as never;
    if (path === 'integrations') return { github: { available: true, connected: false } } as never;
    if (path === 'connectors/scripts') return { scripts: [] } as never;
    if (path === 'keys') return { keys: [] } as never;
    if (path === 'state') return { projects: [], chats: [] } as never;
    if (path === 'connectors/approvals') return { approvals: [] } as never;
    return {} as never;
  });
});
afterEach(() => { resetTrackedSettingsSavesForTests(); vi.unstubAllGlobals(); });

it('keeps a tool access save visible and locked across reopening', async () => {
  const original = vi.mocked(request).getMockImplementation()!;
  let finish!: () => void;
  let current = ['read'];
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'connectors') return { servers: { atlas: { name: 'atlas', type: 'http' } }, defaults: { atlas: current } } as never;
    if (path === 'connectors/server/atlas' && (body as { action?: string })?.action === 'default_tools') return new Promise((resolve) => { finish = () => { current = ['read', 'search']; resolve({}); }; }) as never;
    return original(path, body, ...rest);
  });
  const props = { project: 'p1', projects: [{ id: 'p1', name: 'Alpha' }], onProjectChange: () => {} };
  const first = render(<ToolsConnections {...props} />);
  const row = await screen.findByRole('group', { name: 'atlas' });
  fireEvent.click(within(row).getByRole('button', { name: 'Choose tools' }));
  fireEvent.click(await within(row).findByRole('checkbox', { name: 'search' }));
  const save = within(row).getByRole('button', { name: 'Save general defaults' });
  const draftNotice = within(row).getByText('Unsaved tool selection is kept while Tiller is open.');
  expect(save.compareDocumentPosition(draftNotice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(save);
  await waitFor(() => expect(finish).toBeDefined());
  first.unmount(); render(<ToolsConnections {...props} />);
  const reopened = await screen.findByRole('group', { name: 'atlas' });
  expect(screen.getByRole('status')).toHaveTextContent('Saving access for atlas');
  expect(within(reopened).getByRole('button', { name: /tool selection|Choose tools/ })).toBeDisabled();
  await act(async () => { finish(); });
  await waitFor(() => expect(reopened).toHaveTextContent('2 tools in general defaults'));
  expect(screen.getByRole('status')).toHaveTextContent('Access for atlas · general defaults saved');
  expect(vi.mocked(request).mock.calls.filter(([path, body]) => path === 'connectors/server/atlas' && (body as { action?: string })?.action === 'default_tools')).toHaveLength(1);
});

it('keeps controls locked while a reopened page refreshes after a save', async () => {
  const original = vi.mocked(request).getMockImplementation()!;
  let finish!: () => void;
  let releaseRefresh!: () => void;
  let saved = false;
  let readsAfterSave = 0;
  const catalog = () => ({ servers: { atlas: { name: 'atlas', type: 'http' } }, defaults: { atlas: saved ? ['read', 'search'] : ['read'] } });
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'connectors') {
      if (saved && ++readsAfterSave === 2) return new Promise((resolve) => { releaseRefresh = () => resolve(catalog()); }) as never;
      return catalog() as never;
    }
    if (path === 'connectors/server/atlas' && (body as { action?: string })?.action === 'default_tools') return new Promise((resolve) => { finish = () => { saved = true; resolve({}); }; }) as never;
    return original(path, body, ...rest);
  });
  const props = { project: 'p1', projects: [{ id: 'p1', name: 'Alpha' }], onProjectChange: () => {} };
  const first = render(<ToolsConnections {...props} />);
  const row = await screen.findByRole('group', { name: 'atlas' });
  fireEvent.click(within(row).getByRole('button', { name: 'Choose tools' }));
  fireEvent.click(await within(row).findByRole('checkbox', { name: 'search' }));
  fireEvent.click(within(row).getByRole('button', { name: 'Save general defaults' }));
  await waitFor(() => expect(finish).toBeDefined());
  first.unmount(); render(<ToolsConnections {...props} />);
  const reopened = await screen.findByRole('group', { name: 'atlas' });
  await act(async () => { finish(); });
  await waitFor(() => expect(releaseRefresh).toBeDefined());
  expect(screen.getByText('Refreshing tool settings…')).toBeInTheDocument();
  expect(within(reopened).getByRole('button', { name: /tool selection|Choose tools/ })).toBeDisabled();
  await act(async () => { releaseRefresh(); });
  await waitFor(() => expect(reopened).toHaveTextContent('2 tools in general defaults'));
  expect(within(reopened).getByRole('button', { name: 'Choose tools' })).toBeEnabled();
});

it('keeps a failed connector access change visible after reopening', async () => {
  const original = vi.mocked(request).getMockImplementation()!;
  let fail!: (error: Error) => void;
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'connectors/scripts') return { scripts: [{ name: 'atlassian', builtin: true }] } as never;
    if (path === 'connectors/scripts/atlassian/access') return new Promise((_resolve, reject) => { fail = reject; }) as never;
    return original(path, body, ...rest);
  });
  const props = { project: 'p1', projects: [{ id: 'p1', name: 'Alpha' }], onProjectChange: () => {} };
  const first = render(<ToolsConnections {...props} />);
  const row = await screen.findByRole('group', { name: 'Jira and Confluence connector' });
  fireEvent.click(within(row).getByRole('button', { name: 'Disable' }));
  await waitFor(() => expect(fail).toBeDefined());
  first.unmount(); render(<ToolsConnections {...props} />);
  expect(await screen.findByRole('status')).toHaveTextContent('Saving access for atlassian');
  await act(async () => { fail(new Error('Service unavailable')); });
  expect(await screen.findByRole('alert')).toHaveTextContent('Service unavailable');
  const reopened = await screen.findByRole('group', { name: 'Jira and Confluence connector' });
  await waitFor(() => expect(within(reopened).getByRole('button', { name: 'Disable' })).toBeEnabled());
});

it('shows refresh progress and locks access until the new settings arrive', async () => {
  const original = vi.mocked(request).getMockImplementation()!;
  let reads = 0;
  let finishOld!: (value: unknown) => void;
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'connectors') {
      reads++;
      if (reads === 2) return new Promise((resolve) => { finishOld = resolve; }) as never;
      return { servers: { atlas: { name: 'atlas', type: 'http' } }, defaults: { atlas: ['read'] } } as never;
    }
    return original(path, body, ...rest);
  });
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  const row = await screen.findByRole('group', { name: 'atlas' });
  expect(row).toHaveTextContent('1 tool in general defaults');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(finishOld).toBeDefined());
  expect(screen.getByText('Refreshing tools and connections…')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Refresh' })).toBeDisabled();
  expect(within(row).getByRole('button', { name: 'Choose tools' })).toBeDisabled();
  await act(async () => { finishOld({ servers: { atlas: { name: 'atlas', type: 'http' } }, defaults: { atlas: ['read', 'search'] } }); });
  expect(row).toHaveTextContent('2 tools in general defaults');
  expect(within(row).getByRole('button', { name: 'Choose tools' })).toBeEnabled();
});

it('unlocks refresh after a stalled catalog read and keeps stale access disabled', async () => {
  const original = vi.mocked(request).getMockImplementation()!;
  let reads = 0;
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'connectors' && ++reads === 2) return new Promise(() => {}) as never;
    return original(path, body, ...rest);
  });
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  const row = await screen.findByRole('group', { name: 'atlas' });
  vi.useFakeTimers();
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Tiller did not respond in time');
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();
    expect(within(row).getByRole('button', { name: 'Choose tools' })).toBeDisabled();
  } finally { vi.useRealTimers(); }
});

it('uses the same service name and shows connection changes in the summary', async () => {
  const original = vi.mocked(request).getMockImplementation()!;
  let connected = false;
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'integrations') return { slack: { available: true, connected, pending: false } } as never;
    if (path === 'integrations/slack') { connected = true; return { status: { available: true, connected, pending: false } } as never; }
    return original(path, body, ...rest);
  });
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  const summary = await screen.findByRole('group', { name: 'Slack service' });
  expect(summary).toHaveTextContent('Not connected');
  fireEvent.click(within(summary).getByRole('button', { name: 'Connect' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Connect Slack' }));
  await waitFor(() => expect(summary).toHaveTextContent('Connected'));
  expect(await screen.findByRole('button', { name: 'Disconnect Slack' })).toBeEnabled();
});

it('shows real general access and lets a project return to its inherited default', async () => {
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  const row = await screen.findByRole('group', { name: 'atlas' });
  expect(within(row).getByText(/1 tool in general defaults/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Project settings' }));
  expect(within(row).getByText(/Project override.*1 tool/)).toBeInTheDocument();
  fireEvent.click(within(row).getByRole('button', { name: 'Use general default' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/server/atlas', { action: 'inherit_tools', project: 'p1', expected: { current: ['search'], default: ['read'] } }));
});

it('distinguishes same-named project folders in project settings', async () => {
  const choose = vi.fn();
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'repo', root: '/a/repo' }, { id: 'p2', name: 'repo', root: '/b/repo' }]} onProjectChange={choose} />);
  await screen.findByRole('group', { name: 'atlas' });
  fireEvent.click(screen.getByRole('button', { name: 'Project settings' }));
  expect(screen.getByText('/a/repo')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('combobox', { name: 'Project' }));
  fireEvent.click(screen.getByRole('option', { name: 'repo · /b/repo' }));
  expect(choose).toHaveBeenCalledWith('p2');
});

it('asks for a project before showing project tool access', async () => {
  render(<ToolsConnections project="" projects={[{ id: 'p1', name: 'First' }]} onProjectChange={() => {}} />);
  await screen.findByRole('group', { name: 'atlas' });
  fireEvent.click(screen.getByRole('button', { name: 'Project settings' }));
  expect(screen.getByRole('combobox', { name: 'Project' })).toHaveValue('');
  expect(screen.getByText('Choose a project to view or change its tools.')).toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'atlas' })).not.toBeInTheDocument();
});

it('inspects actual tools before saving a general selection', async () => {
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  const row = await screen.findByRole('group', { name: 'atlas' });
  fireEvent.click(within(row).getByRole('button', { name: 'Choose tools' }));
  fireEvent.click(await within(row).findByRole('checkbox', { name: 'search' }));
  fireEvent.click(within(row).getByRole('button', { name: 'Save general defaults' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/server/atlas', { action: 'default_tools', tools: ['read', 'search'], expected: { current: ['read'], default: null } }));
});

it('keeps separate tool drafts through scope changes and reopening settings', async () => {
  const props = { project: 'p1', projects: [{ id: 'p1', name: 'Alpha' }], onProjectChange: () => {} };
  const first = render(<ToolsConnections {...props} />);
  let row = await screen.findByRole('group', { name: 'atlas' });
  fireEvent.click(within(row).getByRole('button', { name: 'Choose tools' }));
  fireEvent.click(await within(row).findByRole('checkbox', { name: 'search' }));
  fireEvent.click(screen.getByRole('button', { name: 'Project settings' }));
  fireEvent.click(within(row).getByRole('button', { name: 'Choose tools' }));
  fireEvent.click(await within(row).findByRole('checkbox', { name: 'read' }));
  fireEvent.click(screen.getByRole('button', { name: 'General defaults' }));
  fireEvent.click(within(row).getByRole('button', { name: 'Resume tool selection' }));
  expect(await within(row).findByRole('checkbox', { name: 'search' })).toBeChecked();
  first.unmount();
  render(<ToolsConnections {...props} />);
  row = await screen.findByRole('group', { name: 'atlas' });
  fireEvent.click(within(row).getByRole('button', { name: 'Resume tool selection' }));
  expect(await within(row).findByRole('checkbox', { name: 'search' })).toBeChecked();
  fireEvent.click(within(row).getByRole('button', { name: 'Discard selection' }));
  fireEvent.click(screen.getByRole('button', { name: 'Project settings' }));
  fireEvent.click(within(row).getByRole('button', { name: 'Resume tool selection' }));
  expect(await within(row).findByRole('checkbox', { name: 'read' })).toBeChecked();
  expect(within(row).getByRole('checkbox', { name: 'search' })).toBeChecked();
  fireEvent.click(within(row).getByRole('button', { name: 'Discard selection' }));
});

it('does not let a second open editor overwrite a newer tool draft', async () => {
  const props = { project: 'p1', projects: [{ id: 'p1', name: 'Alpha' }], onProjectChange: () => {} };
  const first = render(<ToolsConnections {...props} />);
  const second = render(<ToolsConnections {...props} />);
  const row1 = await within(first.container).findByRole('group', { name: 'atlas' });
  const row2 = await within(second.container).findByRole('group', { name: 'atlas' });
  fireEvent.click(within(row1).getByRole('button', { name: 'Choose tools' }));
  fireEvent.click(within(row2).getByRole('button', { name: 'Choose tools' }));
  await within(row1).findByRole('checkbox', { name: 'search' });
  await within(row2).findByRole('checkbox', { name: 'search' });
  fireEvent.click(within(row1).getByRole('checkbox', { name: 'search' }));
  expect(within(row2).getByRole('alert')).toHaveTextContent('changed in another open editor');
  expect(within(row2).getByRole('button', { name: 'Save general defaults' })).toBeDisabled();
  fireEvent.click(within(row2).getByRole('button', { name: 'Load latest tool draft' }));
  expect(within(row2).getByRole('checkbox', { name: 'search' })).toBeChecked();
  fireEvent.click(within(row2).getByRole('button', { name: 'Discard selection' }));
});

it('keeps a selection and requires review when a general default changes elsewhere', async () => {
  const original = vi.mocked(request).getMockImplementation()!;
  let current = ['read'];
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'connectors') return { servers: { atlas: { name: 'atlas', type: 'http' } }, defaults: { atlas: current } } as never;
    if (path === 'connectors/server/atlas' && (body as { action?: string })?.action === 'default_tools') {
      const write = body as { tools: string[]; expected: { current: string[] } };
      if (JSON.stringify(write.expected.current) !== JSON.stringify(current)) throw new Error('MCP tool access changed elsewhere. Refresh and review your selection before saving.');
      current = write.tools;
      return {} as never;
    }
    return original(path, body, ...rest);
  });
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  const row = await screen.findByRole('group', { name: 'atlas' });
  fireEvent.click(within(row).getByRole('button', { name: 'Choose tools' }));
  fireEvent.click(await within(row).findByRole('checkbox', { name: 'search' }));
  current = ['search'];
  fireEvent.click(within(row).getByRole('button', { name: 'Save general defaults' }));
  expect(await within(row).findByText(/General default: search/)).toHaveTextContent('Your selection is still here');
  expect(within(row).getByRole('checkbox', { name: 'read' })).toBeChecked();
  expect(within(row).getByRole('checkbox', { name: 'search' })).toBeChecked();
  expect(within(row).getByRole('button', { name: 'Save general defaults' })).toBeDisabled();
  fireEvent.click(within(row).getByRole('button', { name: 'Use my selection with current access' }));
  fireEvent.click(within(row).getByRole('button', { name: 'Save general defaults' }));
  await waitFor(() => expect(current).toEqual(['read', 'search']));
});

it('shows and removes saved tools the server no longer reports in both scopes', async () => {
  const original = vi.mocked(request).getMockImplementation()!;
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'connectors') return { servers: { atlas: { name: 'atlas', type: 'http' } }, defaults: { atlas: ['read', 'old_default'] }, projects: { p1: { atlas: ['old_project'] } } } as never;
    return original(path, body, ...rest);
  });
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  const row = await screen.findByRole('group', { name: 'atlas' });
  fireEvent.click(within(row).getByRole('button', { name: 'Choose tools' }));
  const oldDefault = await within(row).findByRole('checkbox', { name: 'old_default (not reported by server)' });
  expect(oldDefault).toBeChecked();
  fireEvent.click(oldDefault);
  fireEvent.click(within(row).getByRole('button', { name: 'Save general defaults' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/server/atlas', { action: 'default_tools', tools: ['read'], expected: { current: ['read', 'old_default'], default: null } }));
  fireEvent.click(screen.getByRole('button', { name: 'Project settings' }));
  fireEvent.click(within(row).getByRole('button', { name: 'Choose tools' }));
  const oldProject = await within(row).findByRole('checkbox', { name: 'old_project (not reported by server)' });
  expect(oldProject).toBeChecked();
  fireEvent.click(oldProject);
  fireEvent.click(within(row).getByRole('button', { name: 'Save project override' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/server/atlas', { action: 'tools', project: 'p1', tools: [], expected: { current: ['old_project'], default: ['read', 'old_default'] } }));
});

it('reports a saved setting separately from a failed refresh and prevents using stale controls', async () => {
  const original = vi.mocked(request).getMockImplementation()!;
  let failCatalog = false;
  let writes = 0;
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'connectors' && failCatalog) throw new Error('Service unavailable');
    if (path === 'connectors/server/atlas' && (body as { action?: string })?.action === 'default_tools') { writes++; failCatalog = true; return {} as never; }
    return original(path, body, ...rest);
  });
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  const row = await screen.findByRole('group', { name: 'atlas' });
  fireEvent.click(within(row).getByRole('button', { name: 'Choose tools' }));
  fireEvent.click(await within(row).findByRole('button', { name: 'Save general defaults' }));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved atlas general defaults. The displayed settings are out of date'));
  expect(screen.getByRole('alert')).toHaveTextContent('Service unavailable');
  expect(within(row).getByRole('button', { name: 'Choose tools' })).toBeDisabled();
  failCatalog = false;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(within(row).getByRole('button', { name: 'Choose tools' })).toBeEnabled());
  expect(writes).toBe(1);
});

it('prevents changing scope or project while a tool inspection is in flight', async () => {
  const original = vi.mocked(request).getMockImplementation()!;
  let finish: (value: unknown) => void = () => {};
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'connectors/server/atlas' && (body as { action?: string })?.action === 'inspect') return new Promise((resolve) => { finish = resolve; }) as never;
    return original(path, body, ...rest);
  });
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }, { id: 'p2', name: 'Beta' }]} onProjectChange={() => {}} />);
  const row = await screen.findByRole('group', { name: 'atlas' });
  fireEvent.click(screen.getByRole('button', { name: 'Project settings' }));
  fireEvent.click(within(row).getByRole('button', { name: 'Choose tools' }));
  expect(screen.getByRole('button', { name: 'General defaults' })).toBeDisabled();
  expect(screen.getByLabelText('Project', { selector: 'input' })).toBeDisabled();
  finish({ state: 'connected', tools: ['read', 'search'] });
  await waitFor(() => expect(screen.getByRole('button', { name: 'General defaults' })).toBeEnabled());
  expect(within(row).getByRole('checkbox', { name: 'search' })).toBeChecked();
});

it('lets one project disable a script while keeping general approval defaults', async () => {
  const original = vi.mocked(request).getMockImplementation()!;
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'connectors/scripts') return { scripts: [{ name: 'atlassian', builtin: true }] } as never;
    return original(path, body, ...rest);
  });
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  const row = await screen.findByRole('group', { name: 'Jira and Confluence connector' });
  expect(within(row).getByText(/General default: Requests approval/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Project settings' }));
  expect(within(row).getByText(/Uses general default: Requests approval/)).toBeInTheDocument();
  fireEvent.click(within(row).getByRole('button', { name: 'Disable for project' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/scripts/atlassian/access', { action: 'project', project: 'p1', enabled: false, expected: { current: null, default: null } }));
});

it('refreshes script access when a project toggle was based on an old general default', async () => {
  const original = vi.mocked(request).getMockImplementation()!;
  let defaultAccess = true;
  let writes = 0;
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'connectors') return { servers: {}, scriptDefaults: { atlassian: defaultAccess }, projectScripts: {} } as never;
    if (path === 'connectors/scripts') return { scripts: [{ name: 'atlassian', builtin: true }] } as never;
    if (path === 'connectors/scripts/atlassian/access') {
      writes++;
      const value = body as { expected: { default: boolean } };
      if (value.expected.default !== defaultAccess) throw new Error('Connector access changed elsewhere. Refresh and review the current setting before trying again.');
      return {} as never;
    }
    return original(path, body, ...rest);
  });
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  const row = await screen.findByRole('group', { name: 'Jira and Confluence connector' });
  fireEvent.click(screen.getByRole('button', { name: 'Project settings' }));
  defaultAccess = false;
  fireEvent.click(within(row).getByRole('button', { name: 'Disable for project' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Connector access changed elsewhere');
  expect(within(row).getByText(/Uses general default: Disabled/)).toBeInTheDocument();
  expect(within(row).getByRole('button', { name: 'Enable for project' })).toBeEnabled();
  expect(writes).toBe(1);
});

it('does not pull open setup panels back into view on a settings refresh', async () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  const props = { project: 'p1', projects: [{ id: 'p1', name: 'Alpha' }], onProjectChange: () => {} };
  const view = render(<ToolsConnections {...props} />);
  await screen.findByRole('group', { name: 'atlas' });
  fireEvent.click(screen.getByRole('button', { name: 'Add or manage MCP servers' }));
  await screen.findByRole('region', { name: 'MCP servers' });
  fireEvent.click(screen.getByRole('button', { name: 'Manage connectors and keys' }));
  scroll.mockClear();
  view.rerender(<ToolsConnections {...props} />);
  expect(scroll.mock.contexts.filter((node) => (node as Element)?.classList?.contains('c-tools-details'))).toHaveLength(0);
});

it('takes you back to connector setup when it is already open', async () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  await screen.findByRole('group', { name: 'atlas' });
  fireEvent.click(screen.getByRole('button', { name: 'Manage connectors and keys' }));
  await screen.findByText('Service sign-ins');
  scroll.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  expect(scroll).toHaveBeenCalledWith({ block: 'start' });
});

it('updates the summary when an MCP server is added from setup', async () => {
  const servers: Record<string, object> = {};
  const original = vi.mocked(request).getMockImplementation()!;
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'connectors' && body) { const server = body as { name: string }; servers[server.name] = { ...server, type: 'http' }; return {} as never; }
    if (path === 'connectors') return { servers, sign_in: {} } as never;
    return original(path, body, ...rest);
  });
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  await screen.findByText('No MCP servers added yet.');
  fireEvent.click(screen.getByRole('button', { name: 'Add or manage MCP servers' }));
  await screen.findByRole('region', { name: 'MCP servers' });
  fireEvent.click(screen.getByText('Add a custom server'));
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'example' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Server URL' }), { target: { value: 'https://example.invalid/mcp' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add server' }));
  expect(await screen.findByText('Added example. All tools are allowed by default; you can choose specific tools above.')).toBeInTheDocument();
  expect(await screen.findByRole('group', { name: 'example' })).toBeInTheDocument();
  expect(screen.queryByText('No MCP servers added yet.')).not.toBeInTheDocument();
});

it('updates the connector summary after saving details and does not claim a connection was verified', async () => {
  const names: string[] = [];
  const original = vi.mocked(request).getMockImplementation()!;
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => {
    if (path === 'keys') return { keys: names.map((name) => ({ name, usedBy: [] })) } as never;
    if (path === 'connectors/scripts') return { scripts: [{ name: 'atlassian', builtin: true }] } as never;
    return original(path, body, ...rest);
  });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { names.push(url.split('/').pop()!); return new Response('{}', { status: 200 }); }));
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  const row = await screen.findByRole('group', { name: 'Jira and Confluence connector' });
  fireEvent.click(within(row).getByRole('button', { name: 'Set up connector' }));
  const form = await screen.findByRole('form', { name: 'Set up Jira and Confluence' });
  for (const label of ['Site address', 'Account email', 'API token']) fireEvent.change(within(form).getByLabelText(label, { selector: 'input' }), { target: { value: 'test' } });
  fireEvent.click(within(form).getByRole('button', { name: 'Save details' }));
  await waitFor(() => expect(within(row).getByText(/Details saved; connection not checked/)).toBeInTheDocument());
});

it('keeps an unfinished connector draft while switching setup sections', async () => {
  const original = vi.mocked(request).getMockImplementation()!;
  vi.mocked(request).mockImplementation(async (path, body, ...rest) => path === 'connectors/scripts'
    ? { scripts: [{ name: 'atlassian', builtin: true }] } as never : original(path, body, ...rest));
  render(<ToolsConnections project="p1" projects={[{ id: 'p1', name: 'Alpha' }]} onProjectChange={() => {}} />);
  const row = await screen.findByRole('group', { name: 'Jira and Confluence connector' });
  fireEvent.click(within(row).getByRole('button', { name: 'Set up connector' }));
  const form = await screen.findByRole('form', { name: 'Set up Jira and Confluence' });
  fireEvent.change(within(form).getByLabelText('Site address', { selector: 'input' }), { target: { value: 'https://example.invalid' } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
  fireEvent.click(within(row).getByRole('button', { name: 'Set up connector' }));
  expect(within(form).getByLabelText('Site address', { selector: 'input' })).toHaveValue('https://example.invalid');
});

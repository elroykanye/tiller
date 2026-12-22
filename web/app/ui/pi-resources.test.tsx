import { act, fireEvent, render, screen, waitFor } from './test-render';
import { choose, chooseListed } from './settings-pick';
import { afterEach, expect, it, vi } from 'vitest';
import { PiResources, resetResourceTrustForTests } from './pi-resources';
afterEach(() => resetResourceTrustForTests());
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('offers a retry when loading projects stalls', async () => {
  let stalled = true;
  vi.mocked(request).mockReset().mockImplementation(async () => stalled ? new Promise(() => {}) as never : { projects: [{ id: 'p', name: 'Project' }] } as never);
  vi.useFakeTimers();
  try {
    render(<PiResources />);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load projects: Tiller did not respond in time');
    stalled = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading projects' }));
    await act(async () => {});
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Project', { selector: 'input' })).toBeEnabled();
  } finally { vi.useRealTimers(); }
});

it('shows a stalled preview error beside its resource and lets it be retried', async () => {
  let stalled = true;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path.endsWith('/preview')) return stalled ? new Promise(() => {}) as never : { path: '/skill.md', content: 'Recovered preview', truncated: false } as never;
    return { trust: 'inherit', inventory: { resources: [{ kind: 'skill', name: 'Example skill', path: '/skill.md', status: 'loaded' }], diagnostics: [], active_tools: [], truncated: false } } as never;
  });
  render(<PiResources project="preview-timeout" />);
  const button = await screen.findByRole('button', { name: 'Preview' });
  vi.useFakeTimers();
  try {
    fireEvent.click(button);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(button.closest('li')).toContainElement(screen.getByRole('alert'));
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load preview: Tiller did not respond in time');
    stalled = false;
    fireEvent.click(button);
    await act(async () => {});
    expect(screen.getByText('Recovered preview')).toBeInTheDocument();
  } finally { vi.useRealTimers(); }
});

it('recovers independently from stalled resource and cache reads', async () => {
  let stalled = true;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (stalled) return new Promise(() => {}) as never;
    if (path.endsWith('/pi/cache')) return { cache: { provider: 'Recovered provider' } } as never;
    return { trust: 'inherit', inventory: null } as never;
  });
  vi.useFakeTimers();
  try {
    render(<PiResources project="resource-timeout" />);
    fireEvent.click(screen.getByRole('button', { name: 'Inspect cache activity' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getAllByRole('alert')).toHaveLength(2);
    expect(screen.getByText(/Could not inspect cache activity: Tiller did not respond in time/)).toBeInTheDocument();
    stalled = false;
    fireEvent.click(screen.getByRole('button', { name: 'Inspect cache activity' }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh resources' }));
    await act(async () => {});
    expect(screen.getByText('Recovered provider')).toBeInTheDocument();
    expect(screen.getByText(/Pi has not reported a resource inventory/)).toBeInTheDocument();
  } finally { vi.useRealTimers(); }
});
it('shows resources reported for the selected project', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ projects: [{ id: 'p1', name: 'Project' }] })
    .mockResolvedValueOnce({ trust: 'inherit', inventory: { resources: [{ kind: 'skill', name: 'research', status: 'loaded', path: '/project/skill.md' }], diagnostics: [], active_tools: ['read'], truncated: false } });
  render(<PiResources />);
  await chooseListed('Project', 'Project');
  expect(await screen.findByLabelText('/project/skill.md')).toBeInTheDocument();
  expect(screen.getByText('loaded')).toBeInTheDocument();
});

it('does not show an old project trust result in the newly selected project', async () => {
  let finish: (value: unknown) => void = () => {};
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path.endsWith('/pi/trust')) return new Promise((resolve) => { finish = resolve; }) as never;
    return { trust: path.includes('/p1/') ? 'inherit' : 'deny', inventory: null } as never;
  });
  const { rerender } = render(<PiResources project="p1" />);
  await screen.findByText(/Pi has not reported a resource inventory/);
  choose('Project resource trust', 'Allow project resources');
  rerender(<PiResources project="p2" />);
  await waitFor(() => expect(screen.getByLabelText('Project resource trust', { selector: 'input' })).toHaveValue('Deny project resources'));
  finish({});
  await waitFor(() => expect(screen.getByLabelText('Project resource trust', { selector: 'input' })).toBeEnabled());
  expect(screen.getByLabelText('Project resource trust', { selector: 'input' })).toHaveValue('Deny project resources');
  expect(screen.queryByText('Project resource trust saved.')).not.toBeInTheDocument();
});

it('confirms when project resource trust is saved', async () => {
  let finish: (value: unknown) => void = () => {};
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path.endsWith('/pi/trust')) return new Promise((resolve) => { finish = resolve; }) as never;
    return { trust: 'inherit', inventory: null } as never;
  });
  render(<PiResources project="p1" />);
  await screen.findByText(/Pi has not reported a resource inventory/);
  expect(screen.getByText(/Changes apply when a new Pi session starts/)).toHaveTextContent('Pi launch settings may also disable project resources.');
  choose('Project resource trust', 'Allow project resources');
  expect(screen.getByRole('status')).toHaveTextContent('Saving project resource trust');
  finish({});
  expect(await screen.findByText('Project resource trust saved.')).toBeInTheDocument();
});

it('can dismiss a failed trust change after the current setting is reloaded', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path.endsWith('/pi/trust')) throw new Error('Connection interrupted');
    return { trust: 'allow', inventory: null } as never;
  });
  render(<PiResources project="trust-error" />);
  await screen.findByText(/Pi has not reported a resource inventory/);
  choose('Project resource trust', 'Deny project resources');
  expect(await screen.findByRole('alert')).toHaveTextContent('Check the current trust setting');
  await waitFor(() => expect(screen.getByLabelText('Project resource trust', { selector: 'input' })).toHaveValue('Allow project resources'));
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss trust error' }));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('distinguishes a saved trust change from a failed resource refresh', async () => {
  let reads = 0;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path.endsWith('/pi/trust')) return {} as never;
    if (++reads === 2) throw new Error('Read unavailable');
    return { trust: reads > 1 ? 'allow' : 'inherit', inventory: null } as never;
  });
  render(<PiResources project="refresh-after-trust" />);
  await screen.findByText(/Pi has not reported a resource inventory/);
  choose('Project resource trust', 'Allow project resources');
  expect(await screen.findByRole('alert')).toHaveTextContent('Trust was saved, but resources could not refresh: Read unavailable');
  expect(screen.getByRole('status')).toHaveTextContent('Project resource trust saved.');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh resources' }));
  await waitFor(() => expect(screen.getByLabelText('Project resource trust', { selector: 'input' })).toHaveValue('Allow project resources'));
  expect(vi.mocked(request).mock.calls.filter(([path]) => path.endsWith('/pi/trust'))).toHaveLength(1);
});

it('keeps the latest selected resource preview when an earlier request finishes late', async () => {
  let finishFirst!: (value: unknown) => void;
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path.endsWith('/preview')) {
      if ((body as { path: string }).path === '/first.md') return new Promise((resolve) => { finishFirst = resolve; }) as never;
      return { path: '/second.md', content: 'Second preview', truncated: false } as never;
    }
    return { trust: 'inherit', inventory: { resources: [{ kind: 'skill', name: 'First', path: '/first.md', status: 'loaded' }, { kind: 'skill', name: 'Second', path: '/second.md', status: 'loaded' }], diagnostics: [], active_tools: [], truncated: false } } as never;
  });
  render(<PiResources project="preview-order" />);
  const previews = await screen.findAllByRole('button', { name: 'Preview' });
  fireEvent.click(previews[0]);
  expect(screen.getByRole('status')).toHaveTextContent('Reading preview…');
  fireEvent.click(previews[1]);
  expect(await screen.findByText('Second preview')).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText('Reading preview…')).toBeNull());
  await act(async () => finishFirst({ path: '/first.md', content: 'Stale preview', truncated: false }));
  expect(screen.getByText('Second preview')).toBeInTheDocument();
  expect(screen.queryByText('Stale preview')).toBeNull();
});

it('keeps the new project save pending when an earlier project save finishes', async () => {
  const pending: Record<string, (value: unknown) => void> = {};
  const saved: Record<string, string> = {};
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path.endsWith('/pi/trust')) return new Promise((resolve) => { pending[path] = (value) => { saved[path.replace('/pi/trust', '/pi/resources')] = (body as { decision: string }).decision; resolve(value); }; }) as never;
    return { trust: saved[path] ?? 'inherit', inventory: null } as never;
  });
  const { rerender } = render(<PiResources project="p1" />);
  await screen.findByText(/Pi has not reported a resource inventory/);
  choose('Project resource trust', 'Allow project resources');
  rerender(<PiResources project="p2" />);
  await screen.findByText(/Pi has not reported a resource inventory/);
  choose('Project resource trust', 'Deny project resources');
  pending['projects/p1/pi/trust']({});
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saving project resource trust'));
  expect(screen.getByLabelText('Project resource trust', { selector: 'input' })).toBeDisabled();
  pending['projects/p2/pi/trust']({});
  expect(await screen.findByText('Project resource trust saved.')).toBeInTheDocument();
  await waitFor(() => expect(screen.getByLabelText('Project resource trust', { selector: 'input' })).toHaveValue('Deny project resources'));
});

it('shows cache activity reported by Pi', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ projects: [{ id: 'p1', name: 'Project' }] })
    .mockResolvedValueOnce({ trust: 'inherit', inventory: null })
    .mockResolvedValueOnce({ cache: { provider: 'openai-codex', model: 'gpt-5', status: { state: 'scheduled', decision: 'warm' }, activity: { requests: 2, completed: 1, unconfirmed: 1, with_cache_reads: 1, without_cache_reads: 0, usage: { input: 100, output: 20, cacheRead: 80, cacheWrite: 10 } } } });
  render(<PiResources />);
  await chooseListed('Project', 'Project');
  await screen.findByText(/Pi has not reported a resource inventory/);
  fireEvent.click(screen.getByRole('button', { name: 'Inspect cache activity' }));
  expect(await screen.findByText(/80 cached input tokens/)).toBeInTheDocument();
  expect(screen.getByText(/scheduled · warm/)).toBeInTheDocument();
});

it('does not replace a newer cache inspection with an older response', async () => {
  let finishFirst!: (value: unknown) => void, calls = 0;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path.endsWith('/pi/cache')) {
      if (++calls === 1) return new Promise((resolve) => { finishFirst = resolve; }) as never;
      return { cache: { provider: 'newer provider' } } as never;
    }
    return { trust: 'inherit', inventory: null } as never;
  });
  render(<PiResources project="cache-order" />);
  await screen.findByText(/Pi has not reported a resource inventory/);
  const inspect = screen.getByRole('button', { name: 'Inspect cache activity' });
  fireEvent.click(inspect);
  expect(screen.getByRole('status')).toHaveTextContent('Reading cache activity…');
  fireEvent.click(inspect);
  expect(await screen.findByText('newer provider')).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByText('Reading cache activity…')).toBeNull());
  await act(async () => finishFirst({ cache: { provider: 'older provider' } }));
  expect(screen.getByText('newer provider')).toBeInTheDocument();
  expect(screen.queryByText('older provider')).toBeNull();
});

it('shows cache activity even if loading the resource inventory failed', async () => {
  let cacheReads = 0;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path.endsWith('/pi/cache')) { if (++cacheReads === 1) throw new Error('Cache unavailable'); return { cache: { provider: 'Cache provider' } } as never; }
    throw new Error('Inventory unavailable');
  });
  render(<PiResources project="cache-without-inventory" />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Inventory unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Inspect cache activity' }));
  expect(await screen.findByText('Could not inspect cache activity: Cache unavailable')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Inspect cache activity' }));
  expect(await screen.findByText('Cache provider')).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('Inventory unavailable');
  expect(screen.queryByText('Reading Pi resources…')).toBeNull();
});

// Elroy, 15 Dec: Settings looked poor. Each resource carried its full path in large code type, wrapping over three lines.
it('shows each resource as one tidy row: name, kind and status, and the file name with its full path as its hint', async () => {
  const path = '/home/elroy/Dev/tiller-preview-0.1.0-calm/runtime/provider-assets/context.ts';
  vi.mocked(request).mockReset().mockResolvedValueOnce({ projects: [{ id: 'p1', name: 'Project' }] })
    .mockResolvedValueOnce({ trust: 'inherit', inventory: { resources: [{ kind: 'extension', name: 'context.ts', status: 'loaded', scope: 'temporary', path }], diagnostics: [], active_tools: [], truncated: false } });
  render(<PiResources />);
  await chooseListed('Project', 'Project');
  const where = await screen.findByLabelText(path);
  expect(where).toHaveTextContent('provider-assets/context.ts');
  expect(where).not.toHaveTextContent('/home/elroy');
  expect(where.closest('ul')).toHaveClass('c-res-list');
});


it('keeps a trust change pending across navigation and reloads the saved value', async () => {
  let finish!: (value: unknown) => void;
  let trust = 'inherit';
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if (path.endsWith('/pi/trust')) return new Promise((resolve) => { finish = () => { trust = (body as { decision: string }).decision; resolve({}); }; }) as never;
    return { trust, inventory: null } as never;
  });
  const view = render(<PiResources project="pending-project" />);
  await screen.findByText(/Pi has not reported a resource inventory/);
  choose('Project resource trust', 'Allow project resources');
  view.unmount();
  render(<PiResources project="pending-project" />);
  expect(screen.getByRole('status')).toHaveTextContent('Saving project resource trust');
  expect(screen.queryByText('Reading Pi resources…')).toBeNull();
  expect(screen.queryByLabelText('Project resource trust', { selector: 'input' })).toBeNull();
  finish({});
  await waitFor(() => expect(screen.getByLabelText('Project resource trust', { selector: 'input' })).toHaveValue('Allow project resources'));
  expect(screen.getByRole('status')).toHaveTextContent('Project resource trust saved');
  expect(vi.mocked(request).mock.calls.filter(([path]) => path.endsWith('/pi/trust'))).toHaveLength(1);
});

it('shows a failed trust change after reopening the same project', async () => {
  let fail!: (error: Error) => void;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path.endsWith('/pi/trust')) return new Promise((_resolve, reject) => { fail = reject; }) as never;
    return { trust: 'inherit', inventory: null } as never;
  });
  const view = render(<PiResources project="failed-trust" />);
  await screen.findByText(/Pi has not reported a resource inventory/);
  choose('Project resource trust', 'Allow project resources');
  view.unmount();
  render(<PiResources project="failed-trust" />);
  fail(new Error('Trust service unavailable'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Trust service unavailable');
  await waitFor(() => expect(screen.getByLabelText('Project resource trust', { selector: 'input' })).toHaveValue('Pi default'));
});

it('does not show another project’s resources when returning to a pending trust change', async () => {
  let finish!: () => void;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path.endsWith('/pi/trust')) return new Promise((resolve) => { finish = () => resolve({}); }) as never;
    const name = path.includes('/other-project/') ? 'Other project skill' : 'First project skill';
    return { trust: 'inherit', inventory: { resources: [{ kind: 'skill', name, status: 'loaded' }], diagnostics: [], active_tools: [], truncated: false } } as never;
  });
  const page = render(<PiResources project="first-project" />);
  await screen.findByText(/First project skill/);
  choose('Project resource trust', 'Allow project resources');
  page.rerender(<PiResources project="other-project" />);
  await screen.findByText(/Other project skill/);
  page.rerender(<PiResources project="first-project" />);
  expect(screen.getByRole('status')).toHaveTextContent('Saving project resource trust');
  expect(screen.queryByText(/Other project skill/)).toBeNull();
  finish();
  await screen.findByText(/First project skill/);
});

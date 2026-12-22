import { act, fireEvent, render, screen, waitFor } from './test-render';
import { afterEach, expect, it, vi } from 'vitest';
import { PiProjectOptions, resetProjectOptionOperationsForTests } from './pi-project-options';
import { choose } from './settings-pick';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
afterEach(() => resetProjectOptionOperationsForTests());

it('recovers a stalled override read without enabling a stale value', async () => {
  let stalled = true;
  vi.mocked(request).mockReset().mockImplementation(async () => stalled ? new Promise(() => {}) as never : { value: 1000, version: 'v1' } as never);
  vi.useFakeTimers();
  try {
    render(<PiProjectOptions project="stalled-override" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Tiller did not respond in time');
    expect(screen.queryByRole('button', { name: 'Save project override' })).toBeNull();
    stalled = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reload project setting' }));
    await act(async () => {});
    expect(screen.getByRole('textbox', { name: 'Value' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Save project override' })).toBeEnabled();
  } finally { vi.useRealTimers(); }
});

it('hides an old editable value immediately while checking a draft against current settings', async () => {
  let finish!: (value: unknown) => void, reads = 0;
  vi.mocked(request).mockReset().mockImplementation(async () => ++reads === 1
    ? { value: 1000, version: 'v1' } as never
    : new Promise((resolve) => { finish = resolve; }) as never);
  render(<PiProjectOptions project="manual-refresh-lock" />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Value' }), { target: { value: '2000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Check current value' }));
  expect(screen.queryByRole('textbox', { name: 'Value' })).toBeNull();
  expect(screen.getByText('Reading the project setting…')).toBeInTheDocument();
  await act(async () => { finish({ value: 1000, version: 'v1' }); });
  expect(screen.getByDisplayValue('2 000')).toBeEnabled();
});

it('offers retry when the standalone project picker fails to load', async () => {
  vi.mocked(request).mockReset().mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValueOnce({ projects: [{ id: 'p', name: 'Project' }] });
  render(<PiProjectOptions />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load projects: Unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading projects' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(screen.getByLabelText('Project', { selector: 'input' })).toBeEnabled();
});

it('keeps a project setting save pending across reopening without allowing a duplicate', async () => {
  let finish!: () => void, current = { value: 1000, version: 'v1' };
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if ('version' in (body as object)) return new Promise((resolve) => { finish = () => { current = { value: 2000, version: 'v2' }; resolve(current); }; }) as never;
    return { ...current } as never;
  });
  const first = render(<PiProjectOptions project="pending-option" />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Value' }), { target: { value: '2000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save project override' }));
  first.unmount();
  render(<PiProjectOptions project="pending-option" />);
  expect(await screen.findByRole('status')).toHaveTextContent('Saving project setting');
  expect(await screen.findByRole('button', { name: 'Save project override' })).toBeDisabled();
  expect(await screen.findByRole('textbox', { name: 'Value' })).toBeDisabled();
  finish();
  expect(await screen.findByText('Project setting saved.')).toBeInTheDocument();
  expect(await screen.findByDisplayValue('2 000')).toBeInTheDocument();
  expect(vi.mocked(request).mock.calls.filter(([, body]) => body && 'version' in body)).toHaveLength(1);
});

it('does not expose an old project value while a save completed elsewhere is being refreshed', async () => {
  let finishSave!: () => void, finishRead!: () => void, reads = 0;
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if ('version' in (body as object)) return new Promise((resolve) => { finishSave = () => resolve({ value: 2000, version: 'v2' }); }) as never;
    if (++reads >= 3) return new Promise((resolve) => { finishRead = () => resolve({ value: 2000, version: 'v2' }); }) as never;
    return { value: 1000, version: 'v1' } as never;
  });
  const first = render(<PiProjectOptions project="refresh-option" />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Value' }), { target: { value: '2000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save project override' }));
  first.unmount();
  render(<PiProjectOptions project="refresh-option" />);
  expect(await screen.findByRole('textbox', { name: 'Value' })).toBeDisabled();
  finishSave();
  await waitFor(() => expect(finishRead).toBeDefined());
  expect(screen.queryByRole('textbox', { name: 'Value' })).not.toBeInTheDocument();
  expect(screen.getByText('Reading the project setting…')).toBeInTheDocument();
  finishRead();
  expect(await screen.findByDisplayValue('2 000')).toBeEnabled();
});

it('reports a failed pending save after reopening and keeps its draft', async () => {
  let fail!: (error: Error) => void;
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if ('version' in (body as object)) return new Promise((_resolve, reject) => { fail = reject; }) as never;
    return { value: 1000, version: 'v1' } as never;
  });
  const first = render(<PiProjectOptions project="failed-pending-option" />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Value' }), { target: { value: '2000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save project override' }));
  first.unmount();
  render(<PiProjectOptions project="failed-pending-option" />);
  expect(await screen.findByRole('status')).toHaveTextContent('Saving project setting');
  fail(new Error('Save unavailable'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Save unavailable');
  expect(await screen.findByDisplayValue('2 000')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved change' }));
});
it('inspects and saves a project override with the observed version', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ projects: [{ id: 'p', name: 'Project' }] })
    .mockResolvedValueOnce({ value: 1000, version: 'v1' }).mockResolvedValueOnce({ value: 2000, version: 'v2' });
  render(<PiProjectOptions />);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  choose('Project', 'Project');
  expect(await screen.findByDisplayValue('1 000')).toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox', { name: 'Value' }), { target: { value: '2000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save project override' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/p/pi/setting', { key: 'compaction.reserveTokens', version: 'v1', value: 2000 }));
});

it('inspects a provider/model compaction override', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ projects: [{ id: 'p', name: 'Project' }] })
    .mockResolvedValueOnce({ value: null, version: 'v1' }).mockResolvedValueOnce({ value: 3000, version: 'v1' });
  render(<PiProjectOptions />);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  choose('Project', 'Project');
  await screen.findByRole('textbox', { name: 'Value' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Model override' }), { target: { value: 'openai-codex/gpt-5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open model setting' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/p/pi/setting', { key: 'compaction.reserveTokens', model: 'openai-codex/gpt-5' }, undefined, expect.any(AbortSignal)));
  expect(await screen.findByDisplayValue('3 000')).toBeInTheDocument();
});

it('does not save or reset a previously opened model while another model is typed', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ value: 1000, version: 'v1' });
  render(<PiProjectOptions project="model-selection-guard" />);
  await screen.findByRole('textbox', { name: 'Value' });
  const model = screen.getByRole('textbox', { name: 'Model override' });
  fireEvent.change(model, { target: { value: 'openai/first' } });
  expect(screen.getByRole('button', { name: 'Save project override' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Reset override' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Open model setting' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/model-selection-guard/pi/setting', { key: 'compaction.reserveTokens', model: 'openai/first' }, undefined, expect.any(AbortSignal)));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save project override' })).toBeEnabled());
  fireEvent.change(model, { target: { value: 'openai/second' } });
  expect(screen.getByText(/apply this model choice before saving or resetting/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save project override' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Reset override' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Open model setting' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/model-selection-guard/pi/setting', { key: 'compaction.reserveTokens', model: 'openai/second' }, undefined, expect.any(AbortSignal)));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save project override' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Save project override' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/model-selection-guard/pi/setting', { key: 'compaction.reserveTokens', model: 'openai/second', value: 1000, version: 'v1' }));
});

it('takes the project chosen in the Settings page header and offers no second project choice (sweep S7)', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ value: 500, version: 'v1' });
  render(<PiProjectOptions project="p-direct" />);
  expect(await screen.findByDisplayValue('500')).toBeInTheDocument();
  expect(screen.queryByLabelText('Project')).toBeNull();
  expect(request).toHaveBeenCalledWith('projects/p-direct/pi/setting', { key: 'compaction.reserveTokens' }, undefined, expect.any(AbortSignal));
});

it('remembers the selected setting and model per project and lists drafts for other settings', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ value: null, version: 'v1' });
  const view = render(<PiProjectOptions project="navigation-a" />);
  await screen.findByRole('textbox', { name: 'Value' });
  choose('Setting', 'Recent compaction tokens');
  await screen.findByRole('textbox', { name: 'Model override' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Model override' }), { target: { value: 'openai-codex/gpt-test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open model setting' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/navigation-a/pi/setting', { key: 'compaction.keepRecentTokens', model: 'openai-codex/gpt-test' }, undefined, expect.any(AbortSignal)));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save project override' })).toBeEnabled());
  fireEvent.change(screen.getByRole('textbox', { name: 'Value' }), { target: { value: '2200' } });
  choose('Setting', 'Maximum retries');
  expect(await screen.findByRole('button', { name: 'Edit Recent compaction tokens · openai-codex/gpt-test' })).toBeInTheDocument();
  view.rerender(<PiProjectOptions project="navigation-b" />);
  await waitFor(() => expect(screen.getByLabelText('Setting', { selector: 'input' })).toHaveValue('Reserved compaction tokens'));
  expect(screen.queryByRole('button', { name: 'Edit Recent compaction tokens · openai-codex/gpt-test' })).toBeNull();
  view.unmount();
  render(<PiProjectOptions project="navigation-a" />);
  await waitFor(() => expect(screen.getByLabelText('Setting', { selector: 'input' })).toHaveValue('Maximum retries'));
  fireEvent.click(screen.getByRole('button', { name: 'Edit Recent compaction tokens · openai-codex/gpt-test' }));
  expect(await screen.findByDisplayValue('2 200')).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Model override' })).toHaveValue('openai-codex/gpt-test');
  fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved change' }));
});

it('keeps an unsaved override with its project and setting across navigation and reopening', async () => {
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    const key = (body as { key: string }).key;
    return { value: path.includes('/draft-a/') ? (key === 'compaction.reserveTokens' ? 1000 : 20) : 9000, version: 'v1' } as never;
  });
  const view = render(<PiProjectOptions project="draft-a" />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Value' }), { target: { value: '2200' } });
  choose('Setting', 'Recent compaction tokens');
  expect(await screen.findByDisplayValue('20')).toBeInTheDocument();
  choose('Setting', 'Reserved compaction tokens');
  expect(await screen.findByDisplayValue('2 200')).toBeInTheDocument();
  expect(screen.getByText(/unsaved changes/i)).toBeInTheDocument();
  view.rerender(<PiProjectOptions project="draft-b" />);
  expect(await screen.findByDisplayValue('9 000')).toBeInTheDocument();
  view.unmount();
  render(<PiProjectOptions project="draft-a" />);
  expect(await screen.findByDisplayValue('2 200')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved change' }));
  expect(screen.getByDisplayValue('1 000')).toBeInTheDocument();
});

it('warns when a saved draft is stale and requires a deliberate choice before applying it', async () => {
  let version = 'v1';
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if ('version' in (body as object)) return { value: 2000, version: 'v3' } as never;
    return { value: version === 'v1' ? 1000 : 1500, version } as never;
  });
  const view = render(<PiProjectOptions project="draft-stale" />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Value' }), { target: { value: '2000' } });
  view.unmount();
  version = 'v2';
  render(<PiProjectOptions project="draft-stale" />);
  expect(await screen.findByDisplayValue('2 000')).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(/changed since/i);
  expect(screen.getByRole('button', { name: 'Save project override' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Use draft with current settings' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save project override' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/draft-stale/pi/setting', { key: 'compaction.reserveTokens', version: 'v2', value: 2000 }));
});

it('lets a user check the current value after a save conflict without losing the draft', async () => {
  let current = { value: 1000, version: 'v1' };
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if ('version' in (body as object)) throw new Error('Project settings changed. Reopen the field to see the current value.');
    return current as never;
  });
  render(<PiProjectOptions project="draft-conflict" />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Value' }), { target: { value: '2000' } });
  current = { value: 1500, version: 'v2' };
  fireEvent.click(screen.getByRole('button', { name: 'Save project override' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/changed/i);
  fireEvent.click(screen.getByRole('button', { name: 'Check current value' }));
  expect(await screen.findByDisplayValue('2 000')).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(/current value is 1500/i);
  fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved change' }));
  expect(screen.getByDisplayValue('1 500')).toBeInTheDocument();
});

it('does not place the previous project save result in a newly selected project', async () => {
  let finishSave!: (value: unknown) => void;
  vi.mocked(request).mockReset().mockImplementation(async (path, body) => {
    if ('version' in (body as object)) return await new Promise<unknown>((resolve) => { finishSave = resolve; }) as never;
    return { value: path.includes('race-a') ? 1000 : 8000, version: 'v1' } as never;
  });
  const view = render(<PiProjectOptions project="race-a" />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Value' }), { target: { value: '2000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save project override' }));
  view.rerender(<PiProjectOptions project="race-b" />);
  expect(await screen.findByDisplayValue('8 000')).toBeInTheDocument();
  finishSave({ value: 2000, version: 'v2' });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save project override' })).toBeEnabled());
  expect(screen.getByDisplayValue('8 000')).toBeInTheDocument();
});

it('does not erase a newer draft when a save finishes after the page was reopened', async () => {
  let finishSave!: (value: unknown) => void;
  vi.mocked(request).mockReset().mockImplementation(async (_path, body) => {
    if ('version' in (body as object)) return await new Promise<unknown>((resolve) => { finishSave = resolve; }) as never;
    return { value: 1000, version: 'v1' } as never;
  });
  const view = render(<PiProjectOptions project="race-reopen" />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Value' }), { target: { value: '2000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save project override' }));
  view.unmount();
  const reopened = render(<PiProjectOptions project="race-reopen" />);
  fireEvent.change(await screen.findByDisplayValue('2 000'), { target: { value: '3000' } });
  finishSave({ value: 2000, version: 'v2' });
  await Promise.resolve();
  reopened.unmount();
  render(<PiProjectOptions project="race-reopen" />);
  expect(await screen.findByDisplayValue('3 000')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Discard unsaved change' }));
});

it('retries an initial project setting read without leaving the page', async () => {
  vi.mocked(request).mockReset().mockRejectedValueOnce(new Error('Project is temporarily unavailable')).mockResolvedValueOnce({ value: 42, version: 'v1' });
  render(<PiProjectOptions project="retry-read" />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Project is temporarily unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Reload project setting' }));
  expect(await screen.findByDisplayValue('42')).toBeInTheDocument();
});

it('shows the limit before saving and accepts model IDs containing @ and ~', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ value: null, version: 'v1' });
  render(<PiProjectOptions project="validation-test" />);
  fireEvent.change(await screen.findByRole('textbox', { name: 'Value' }), { target: { value: '1000001' } });
  expect(screen.getByRole('alert')).toHaveTextContent(/1,000,000/);
  expect(screen.getByRole('button', { name: 'Save project override' })).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox', { name: 'Value' }), { target: { value: '1000000' } });
  expect(screen.getByRole('button', { name: 'Save project override' })).toBeEnabled();
  fireEvent.change(screen.getByRole('textbox', { name: 'Model override' }), { target: { value: '@cf/~google/gemma' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open model setting' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/validation-test/pi/setting', { key: 'compaction.reserveTokens', model: '@cf/~google/gemma' }, undefined, expect.any(AbortSignal)));
});


it('explains that project trust controls whether Pi applies an override', async () => {
  vi.mocked(request).mockReset().mockResolvedValue({ value: null, version: 'v1' });
  const open = vi.fn();
  render(<PiProjectOptions project="trust-project" onProjectResources={open} />);
  expect(screen.getByText(/Pi uses project settings only when the project is trusted/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Review project trust' }));
  expect(open).toHaveBeenCalledOnce();
});

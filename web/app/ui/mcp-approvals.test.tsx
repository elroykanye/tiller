import { act, fireEvent, render, renderHook, screen, waitFor } from './test-render';
import { afterEach, expect, it, vi } from 'vitest';
import { McpApprovals } from './mcp-approvals';
import { resetTrackedSettingsSavesForTests } from './tracked-settings-save';
import { useAttention } from './attention';
import type { TeamsClient } from './teams-client';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
afterEach(() => resetTrackedSettingsSavesForTests());
it('shows the request and records a decision against its nonce', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ approvals: [{ id: 'op', project: 'p', owner: 'chat', kind: 'chat', request: { nonce: 'n', tool: 'mcp__test__send', input: { text: 'hello' } } }] }).mockResolvedValueOnce({}).mockResolvedValueOnce({ approvals: [] });
  render(<McpApprovals projects={[{ id: 'p', name: 'My project' }]} chats={[{ id: 'chat', title: 'Build lane' }]} />);
  expect(await screen.findByText(/test · send/)).toBeInTheDocument();
  expect(screen.getByText(/My project · Build lane/)).toBeInTheDocument();
  expect(screen.getByText(/hello/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/approvals/op', { nonce: 'n', allow: false }));
});

it('distinguishes an accepted decision from a failed refresh and prevents another decision', async () => {
  const approval = { id: 'op', project: 'p', owner: 'chat', kind: 'chat', request: { nonce: 'n', tool: 'mcp__test__send', input: {} } };
  vi.mocked(request).mockReset().mockResolvedValueOnce({ approvals: [approval] }).mockResolvedValueOnce({})
    .mockRejectedValueOnce(new Error('List unavailable')).mockResolvedValueOnce({ approvals: [] });
  render(<McpApprovals />);
  fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The decision was accepted');
  expect(screen.getByRole('button', { name: 'Allow once' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh approval requests' }));
  expect(await screen.findByText('No MCP calls are waiting for approval.')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(vi.mocked(request).mock.calls.filter(([path]) => path === 'connectors/approvals/op')).toHaveLength(1);
});

it('offers a retry when the initial approval list cannot be loaded', async () => {
  vi.mocked(request).mockReset().mockRejectedValueOnce(new Error('Service unavailable')).mockResolvedValueOnce({ approvals: [] });
  render(<McpApprovals />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Service unavailable');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh approval requests' }));
  expect(await screen.findByText('No MCP calls are waiting for approval.')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps a decision locked after reopening until it settles and the list refreshes', async () => {
  const approval = { id: 'op', project: 'p', owner: 'chat', kind: 'chat', request: { nonce: 'n', tool: 'mcp__test__send', input: {} } };
  let finish!: () => void;
  let pending = true;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'connectors/approvals/op') return new Promise((resolve) => { finish = () => { pending = false; resolve({}); }; }) as never;
    return { approvals: pending ? [approval] : [] } as never;
  });
  const first = render(<McpApprovals />);
  fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));
  await waitFor(() => expect(finish).toBeDefined());
  first.unmount(); render(<McpApprovals />);
  expect(await screen.findByRole('button', { name: 'Allow once' })).toBeDisabled();
  expect(screen.getByRole('status')).toHaveTextContent('Sending decision for test · send');
  finish();
  expect(await screen.findByText('No MCP calls are waiting for approval.')).toBeInTheDocument();
  expect(vi.mocked(request).mock.calls.filter(([path]) => path === 'connectors/approvals/op')).toHaveLength(1);
});

it('shows an interrupted decision after reopening', async () => {
  const approval = { id: 'op', project: 'p', owner: 'chat', kind: 'chat', request: { nonce: 'n', tool: 'mcp__test__send', input: {} } };
  let fail!: (error: Error) => void;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'connectors/approvals/op') return new Promise((_resolve, reject) => { fail = reject; }) as never;
    return { approvals: [approval] } as never;
  });
  const first = render(<McpApprovals />);
  fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));
  await waitFor(() => expect(fail).toBeDefined());
  first.unmount(); render(<McpApprovals />);
  fail(new Error('Connection interrupted'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Connection interrupted');
  expect(screen.getByRole('alert')).toHaveTextContent('Check the request list');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Dismiss approval error' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss approval error' }));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('shares the decision lock between Settings and the notification card', async () => {
  const approval = { id: 'op', project: 'p', owner: 'chat', kind: 'chat', request: { nonce: 'n', tool: 'mcp__test__send', input: {} } };
  let finish!: () => void;
  let pending = true;
  vi.mocked(request).mockReset().mockImplementation(async (path) => {
    if (path === 'connectors/approvals/op') return new Promise((resolve) => { finish = () => { pending = false; resolve({}); }; }) as never;
    return { approvals: pending ? [approval] : [] } as never;
  });
  const client = { approvals: vi.fn(async () => pending ? [approval] : []), decideApproval: vi.fn(async () => ({})) } as unknown as TeamsClient;
  const { result } = renderHook(() => useAttention(client, true, { project: () => null, owner: () => null }));
  render(<McpApprovals />);
  await waitFor(() => expect(result.current).toHaveLength(1));
  fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));
  await waitFor(() => expect(result.current[0].pending).toBe(true));
  await expect(result.current[0].answer('deny')).rejects.toThrow('still being sent');
  expect(client.decideApproval).not.toHaveBeenCalled();
  await act(async () => { finish(); });
});

it('locks Settings while the notification card sends a decision', async () => {
  const approval = { id: 'op', project: 'p', owner: 'chat', kind: 'chat', request: { nonce: 'n', tool: 'mcp__test__send', input: {} } };
  let finish!: () => void;
  let pending = true;
  vi.mocked(request).mockReset().mockImplementation(async () => ({ approvals: pending ? [approval] : [] }) as never);
  const client = { approvals: vi.fn(async () => pending ? [approval] : []), decideApproval: vi.fn(() => new Promise((resolve) => { finish = () => { pending = false; resolve({}); }; })) } as unknown as TeamsClient;
  const { result } = renderHook(() => useAttention(client, true, { project: () => null, owner: () => null }));
  render(<McpApprovals />);
  await waitFor(() => expect(result.current).toHaveLength(1));
  const allow = await screen.findByRole('button', { name: 'Allow once' });
  let sending!: Promise<unknown>;
  act(() => { sending = result.current[0].answer('deny'); });
  await waitFor(() => expect(allow).toBeDisabled());
  expect(screen.getByRole('status')).toHaveTextContent('Sending decision for test · send');
  await act(async () => { finish(); await sending; });
  expect(await screen.findByText('No MCP calls are waiting for approval.')).toBeInTheDocument();
});

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { McpApprovals } from './mcp-approvals';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('shows the request and records a decision against its nonce', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ approvals: [{ id: 'op', project: 'p', owner: 'chat', kind: 'chat', request: { nonce: 'n', tool: 'mcp__test__send', input: { text: 'hello' } } }] }).mockResolvedValueOnce({}).mockResolvedValueOnce({ approvals: [] });
  render(<McpApprovals />);
  expect(await screen.findByText(/mcp__test__send/)).toBeInTheDocument();
  expect(screen.getByText(/hello/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('connectors/approvals/op', { nonce: 'n', allow: false }));
});

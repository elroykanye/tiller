import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { McpHistory } from './mcp-history';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('shows recorded decisions and outcomes for a project', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ projects: [{ id: 'p', name: 'Project' }] })
    .mockResolvedValueOnce({ history: [{ nonce: 'n', tool: 'mcp__test__send', owner: 'c', kind: 'chat', allow: true, timestamp_ms: 1000, outcome: 'reported_success' }], older: null });
  render(<McpHistory />);
  fireEvent.change(await screen.findByRole('combobox', { name: 'Project' }), { target: { value: 'p' } });
  expect(await screen.findByText(/mcp__test__send/)).toBeInTheDocument();
  expect(screen.getByText(/reported success/)).toBeInTheDocument();
});

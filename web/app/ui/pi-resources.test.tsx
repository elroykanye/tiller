import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PiResources } from './pi-resources';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('shows resources reported for the selected project', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ projects: [{ id: 'p1', name: 'Project' }] })
    .mockResolvedValueOnce({ trust: 'inherit', inventory: { resources: [{ kind: 'skill', name: 'research', status: 'loaded', path: '/project/skill.md' }], diagnostics: [], active_tools: ['read'], truncated: false } });
  render(<PiResources />);
  fireEvent.change(await screen.findByRole('combobox', { name: 'Project' }), { target: { value: 'p1' } });
  expect(await screen.findByText('/project/skill.md')).toBeInTheDocument();
  expect(screen.getByText('loaded')).toBeInTheDocument();
});

it('shows cache activity reported by Pi', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ projects: [{ id: 'p1', name: 'Project' }] })
    .mockResolvedValueOnce({ trust: 'inherit', inventory: null })
    .mockResolvedValueOnce({ cache: { provider: 'openai-codex', model: 'gpt-5', status: { state: 'scheduled', decision: 'warm' }, activity: { requests: 2, completed: 1, unconfirmed: 1, with_cache_reads: 1, without_cache_reads: 0, usage: { input: 100, output: 20, cacheRead: 80, cacheWrite: 10 } } } });
  render(<PiResources />);
  fireEvent.change(await screen.findByRole('combobox', { name: 'Project' }), { target: { value: 'p1' } });
  await screen.findByText(/Pi has not reported a resource inventory/);
  fireEvent.click(screen.getByRole('button', { name: 'Inspect cache activity' }));
  expect(await screen.findByText(/80 cached input tokens/)).toBeInTheDocument();
  expect(screen.getByText(/scheduled · warm/)).toBeInTheDocument();
});

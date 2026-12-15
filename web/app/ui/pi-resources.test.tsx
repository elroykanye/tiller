import { fireEvent, render, screen } from './test-render';
import { chooseListed } from './settings-pick';
import { expect, it, vi } from 'vitest';
import { PiResources } from './pi-resources';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('shows resources reported for the selected project', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ projects: [{ id: 'p1', name: 'Project' }] })
    .mockResolvedValueOnce({ trust: 'inherit', inventory: { resources: [{ kind: 'skill', name: 'research', status: 'loaded', path: '/project/skill.md' }], diagnostics: [], active_tools: ['read'], truncated: false } });
  render(<PiResources />);
  await chooseListed('Project', 'Project');
  expect(await screen.findByLabelText('/project/skill.md')).toBeInTheDocument();
  expect(screen.getByText('loaded')).toBeInTheDocument();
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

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

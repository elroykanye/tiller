import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PiContextComparison } from './pi-context-comparison';
vi.mock('./pi-context-inspector', () => ({ PiContextInspector: ({ captureId }: { captureId: string }) => <p>{captureId}</p> }));
it('presents two captures independently', () => {
  render(<PiContextComparison first="a" second="b" />);
  expect(screen.getByRole('region', { name: 'First turn' })).toHaveTextContent('a');
  expect(screen.getByRole('region', { name: 'Second turn' })).toHaveTextContent('b');
});

import { fireEvent } from '@testing-library/react';
import { request } from '../../lib/runner';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
it('reports added and removed rules from captured requests', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ requests: [{ provider: 'p', model: 'a', observations: { rule_paths: ['old'], advertised_skills: [], read_skills: [], active_tools: [], called_tools: [] } }] })
    .mockResolvedValueOnce({ requests: [{ provider: 'p', model: 'b', observations: { rule_paths: ['new'], advertised_skills: [], read_skills: [], active_tools: [], called_tools: [] } }] });
  render(<PiContextComparison first="a" second="b" />);
  fireEvent.click(screen.getByRole('button', { name: 'Compare reported resources' }));
  expect(await screen.findByText('Added: new')).toBeInTheDocument();
  expect(screen.getByText('Removed: old')).toBeInTheDocument();
});

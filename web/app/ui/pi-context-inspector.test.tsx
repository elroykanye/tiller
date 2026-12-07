import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PiContextInspector } from './pi-context-inspector';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('shows the rules and tools reported for a captured turn', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ requests: [{ request: 1, model: 'gpt-5', provider: 'openai', messages: [], omitted_messages: 0, observations: { rule_paths: ['/project/AGENTS.md'], advertised_skills: ['review'], read_skills: [], active_tools: ['read'], completed_tools: [] } }] });
  render(<PiContextInspector captureId="capture" />);
  fireEvent.click(screen.getByRole('button', { name: 'Inspect captured context' }));
  expect(await screen.findByText('/project/AGENTS.md')).toBeInTheDocument();
  expect(screen.getByText('review')).toBeInTheDocument();
});

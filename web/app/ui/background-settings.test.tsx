import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { BackgroundSettings } from './background-settings';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('shows output for the task belonging to the selected chat', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ chats: [{ id: 'c', title: 'Chat' }] })
    .mockResolvedValueOnce({ tasks: [{ task_id: 't', script: 'npm test', phase: 'Exited', elapsed_ms: 20 }] })
    .mockResolvedValueOnce({ text: 'tests passed', truncated: false, phase: 'Exited' });
  render(<BackgroundSettings />);
  fireEvent.change(await screen.findByRole('combobox', { name: 'Chat' }), { target: { value: 'c' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Show output' }));
  expect(await screen.findByText('tests passed')).toBeInTheDocument();
  await waitFor(() => expect(request).toHaveBeenCalledWith('chats/c/background', { action: 'output', task_id: 't' }));
});

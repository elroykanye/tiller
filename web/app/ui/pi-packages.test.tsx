import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PiPackages } from './pi-packages';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('lists Pi packages for the selected project and disables a package', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ projects: [{ id: 'p', name: 'Project' }] })
    .mockResolvedValueOnce({ packages: [{ source: 'npm:example', scope: 'project', status: 'available', version: '1.0' }] })
    .mockResolvedValueOnce({ packages: [{ source: 'npm:example', scope: 'project', status: 'disabled', version: '1.0' }] });
  render(<PiPackages />);
  fireEvent.change(await screen.findByRole('combobox', { name: 'Project' }), { target: { value: 'p' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Disable npm:example' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/p/pi/packages', { action: 'set_enabled', source: 'npm:example', enabled: false }));
});

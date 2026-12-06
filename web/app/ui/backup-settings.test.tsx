import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BackupSettings } from './backup-settings';
afterEach(() => vi.unstubAllGlobals());
it('previews a backup before allowing import', async () => {
  const fetcher = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith('preview') ? { token: 'review-token', projects: 1, chats: 2, runs: 3 } : { imported: true, unlocated: 1 }), { status: 200 }));
  vi.stubGlobal('fetch', fetcher);
  render(<BackupSettings />);
  fireEvent.change(screen.getByLabelText('Choose a Tiller backup'), { target: { files: [new File(['{}'], 'tiller.json', { type: 'application/json' })] } });
  expect(await screen.findByText(/2 chats/)).toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Import backup' }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledWith('/api/workspace/backup/confirm', expect.objectContaining({ method: 'POST', body: JSON.stringify({ token: 'review-token' }) })));
});

import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { CodeWorkspace } from './code-workspace';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
vi.mock('./code-editor', () => ({ CodeEditor: () => <div>Editor</div> }));
vi.mock('./file-tree', () => ({ ProjectFileTree: () => <div>Tree</div> }));
import { request } from '../../lib/runner';
it('searches project filenames on the server and reports a result limit', async () => {
  vi.mocked(request).mockResolvedValueOnce({ paths: ['src/late-file.ts'], limited: true, incomplete: true });
  render(<CodeWorkspace project="p" />);
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a file to open' }), { target: { value: 'late' } });
  expect(await screen.findByRole('button', { name: 'src/late-file.ts' })).toBeInTheDocument();
  expect(screen.getByText(/Search reached its limit/)).toBeInTheDocument();
  expect(screen.getByText(/Some folders could not be searched/)).toBeInTheDocument();
  expect(request).toHaveBeenCalledWith('projects/p/find-files?query=late', undefined, undefined, expect.any(AbortSignal));
});
it('focuses quick open when Ctrl P is pressed', () => {
  render(<CodeWorkspace project="p" />);
  fireEvent.keyDown(window, { key: 'p', ctrlKey: true });
  expect(screen.getByRole('searchbox', { name: 'Find a file to open' })).toHaveFocus();
});

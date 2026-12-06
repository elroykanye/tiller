import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ResearchDesk } from './research-desk';
vi.mock('../../lib/runner', () => ({ request: vi.fn() }));
import { request } from '../../lib/runner';
it('creates a claim in the project notebook', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ claims: [] }).mockResolvedValueOnce({ claims: [{ id: 'c', revision: 'r', title: 'A claim', draft: '', assessment: 'unverified', sources: [], citations: [] }] });
  render(<ResearchDesk project="p" />);
  fireEvent.change(await screen.findByLabelText('New claim'), { target: { value: 'A claim' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add claim' }));
  expect(await screen.findByText('A claim')).toBeInTheDocument();
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/p/notebook', { action: 'claim', title: 'A claim' }));
});

it('searches references and imports selected evidence into the claim', async () => {
  const claim = { id: 'c', revision: 'r', title: 'A claim', draft: '', assessment: 'unverified', sources: [], citations: [] };
  vi.mocked(request).mockReset().mockResolvedValueOnce({ claims: [claim] })
    .mockResolvedValueOnce({ search: 'search-id', results: [{ doi: '10.1234/a', title: 'Paper', authors: 'Author', year: 2024 }] })
    .mockResolvedValueOnce({ claims: [claim] });
  render(<ResearchDesk project="p" />);
  fireEvent.click(await screen.findByRole('button', { name: 'A claim' }));
  fireEvent.change(screen.getByLabelText('Search Crossref'), { target: { value: 'topic' } });
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: /Paper/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Import selected references' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/p/notebook', { action: 'import', id: 'c', revision: 'r', search: 'search-id', dois: ['10.1234/a'] }));
});

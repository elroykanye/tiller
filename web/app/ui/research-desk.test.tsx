import { fireEvent, render, screen, waitFor } from './test-render';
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

it('takes a claim in a field that wraps, so a long claim is never clipped at 900px (Manager, frame 299)', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ claims: [] });
  render(<ResearchDesk project="p" />);
  const box = await screen.findByLabelText('New claim');
  expect(box.tagName).toBe('TEXTAREA');
  expect(box).toHaveAttribute('rows', '2');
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

it('saves searches and annotates a versioned evidence passage', async () => {
  const source = { documentId: 'a.md', version: 'v1', title: 'Notes', file: 'a.md', excerpt: 'Evidence', locator: { span: 'Lines 1–2' }, tags: [] };
  const claim = { id: 'c', revision: 'r', title: 'A claim', draft: '', assessment: 'unverified', sources: [source], citations: [] };
  vi.mocked(request).mockReset().mockResolvedValueOnce({ claims: [claim], searches: [] })
    .mockResolvedValueOnce({ claims: [claim], searches: ['climate'] }).mockResolvedValueOnce({ claims: [claim], searches: ['climate'] });
  render(<ResearchDesk project="p" />);
  fireEvent.click(await screen.findByRole('button', { name: 'A claim' }));
  fireEvent.change(screen.getByLabelText('Search Crossref'), { target: { value: 'climate' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save search' }));
  expect(await screen.findByRole('button', { name: 'climate' })).toBeInTheDocument();
  fireEvent.click(screen.getByText('Evidence notes'));
  fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Check this argument' } });
  fireEvent.change(screen.getByLabelText('Tags (comma separated)'), { target: { value: 'review, sources' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save evidence notes' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/p/notebook', { action: 'annotate', id: 'c', revision: 'r', document: 'a.md', version: 'v1', span: 'Lines 1–2', note: 'Check this argument', tags: ['review', 'sources'] }));
});

it('adds a manual bibliographic reference to the selected claim', async () => {
  const claim = { id: 'c', revision: 'r', title: 'A claim', draft: '', assessment: 'unverified', sources: [], citations: [] };
  vi.mocked(request).mockReset().mockResolvedValueOnce({ claims: [claim] }).mockResolvedValueOnce({ claims: [claim] });
  render(<ResearchDesk project="p" />);
  fireEvent.click(await screen.findByRole('button', { name: 'A claim' }));
  fireEvent.click(screen.getByText('Add a reference manually'));
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'My source' } });
  fireEvent.change(screen.getByLabelText('Author'), { target: { value: 'A. Author' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add reference' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('projects/p/notebook', { action: 'import_library', id: 'c', revision: 'r', records: [{ title: 'My source', author: 'A. Author', year: '', doi: '' }] }));
});

it('shows citations actually linked to the claim', async () => {
  const citation = { documentId: 'paper', version: 'v1', title: 'Paper', file: 'paper.pdf', excerpt: 'Evidence', locator: { span: 'Lines 1–2', page: 2 } };
  vi.mocked(request).mockReset().mockResolvedValueOnce({ claims: [{ id: 'c', revision: 'r', title: 'A claim', draft: '', assessment: 'supported', sources: [], citations: [citation] }] });
  render(<ResearchDesk project="p" />);
  fireEvent.click(await screen.findByRole('button', { name: 'A claim' }));
  expect(screen.getByText('Paper · Page 2 · Lines 1–2')).toBeInTheDocument();
});

it('keeps Export notebook disabled with the reason until the notebook has a claim (frame 135: the engine refused an empty export)', async () => {
  vi.mocked(request).mockReset().mockResolvedValueOnce({ claims: [] });
  render(<ResearchDesk project="p" />);
  const exportButton = await screen.findByRole('button', { name: 'Export notebook' });
  await waitFor(() => expect(screen.getByText(/^No claims yet\./)).toBeInTheDocument());
  expect(exportButton).toBeDisabled();
  expect(exportButton).toHaveAccessibleDescription('Add a claim first: the notebook is saved with its first claim.');
});

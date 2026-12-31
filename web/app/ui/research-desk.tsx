'use client';

import { useEffect, useRef, useState } from 'react';
import { request } from '../../lib/runner';
import { isNativeDesktop } from '../../lib/desktop-origin';
import { FileTree } from './file-tree';
import { Button } from '@mantine/core';
import { ChoiceMenu } from './choice-menu';

const EXPORT_FORMATS = [{ value: 'md', label: 'Markdown' }, { value: 'tex', label: 'LaTeX' }, { value: 'docx', label: 'Word' }, { value: 'pdf', label: 'PDF' },
  { value: 'bib', label: 'BibTeX' }, { value: 'ris', label: 'RIS' }, { value: 'csl', label: 'CSL JSON' }];
const ASSESSMENTS = [{ value: 'unverified', label: 'Unverified' }, { value: 'supported', label: 'Supported' }, { value: 'contested', label: 'Contested' }];

type Source = { documentId: string; version: string; title: string; file: string; excerpt: string; locator: { span: string; page?: number }; annotation?: string; tags?: string[] };
type Claim = { id: string; revision: string; title: string; draft: string; assessment: string; sources: Source[]; citations: Source[] };
type Book = { claims: Claim[]; searches?: string[] };
type Search = { search: string; results: { doi: string; title: string; authors: string; year: number | null }[] };

export function ResearchDesk({ project }: { project: string }) {
  const generation = useRef(0);
  const [book, setBook] = useState<Book | null>(null);
  const [selected, setSelected] = useState('');
  const [title, setTitle] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [path, setPath] = useState('');
  const [choosingFile, setChoosingFile] = useState(false);
  const [first, setFirst] = useState('1');
  const [last, setLast] = useState('10');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Search | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [format, setFormat] = useState('md');
  const [reference, setReference] = useState({ title: '', author: '', year: '', doi: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    generation.current += 1;
    setBusy(false); setChoosingFile(false);
    setBook(null); setError(null); setDrafts({}); setSelected(''); setResults(null); setChosen([]); setReference({ title: '', author: '', year: '', doi: '' });
    void request<Book>(`projects/${encodeURIComponent(project)}/notebook`, { action: 'list' })
      .then((value) => { if (live) setBook(value); })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; generation.current += 1; };
  }, [project]);
  const act = async (body: { action: string } & Record<string, unknown>) => {
    if (busy) return;
    const currentGeneration = generation.current;
    setBusy(true); setError(null);
    try { const result = await request<Book>(`projects/${encodeURIComponent(project)}/notebook`, body); if (generation.current === currentGeneration) { setBook(result); if (body.action === 'claim') setTitle(''); if (body.action === 'import_library') setReference({ title: '', author: '', year: '', doi: '' }); } }
    catch (problem) { if (generation.current === currentGeneration) setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { if (generation.current === currentGeneration) setBusy(false); }
  };
  const search = async () => {
    if (busy || !query.trim()) return;
    const currentGeneration = generation.current;
    setBusy(true); setError(null); setResults(null); setChosen([]);
    try { const result = await request<Search>(`projects/${encodeURIComponent(project)}/notebook`, { action: 'search', query }); if (generation.current === currentGeneration) setResults(result); }
    catch (problem) { if (generation.current === currentGeneration) setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { if (generation.current === currentGeneration) setBusy(false); }
  };
  const claim = book?.claims.find((item) => item.id === selected);
  const exportReport = async () => {
    setError(null);
    try {
      if (isNativeDesktop()) {
        await request('desktop/export-research', { project, format }, { 'x-tiller-desktop': 'export-research' });
      } else {
        const response = await fetch(`/api/projects/${encodeURIComponent(project)}/research-report?format=${encodeURIComponent(format)}`);
        if (!response.ok) throw new Error('Could not export the research notebook.');
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement('a'); link.href = url; link.download = `research-notebook.${format === 'csl' ? 'json' : format}`; link.click(); URL.revokeObjectURL(url);
      }
    } catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
  };
  return <section aria-label="Research workspace" className="c-desk">
    <h1>Research</h1><p className="c-meta">Track claims, link passages and export your notebook.</p>
    {error && <p role="alert" className="c-meta">{error}</p>}
    {!book && !error && <p className="c-meta">Opening research notebook…</p>}
    <div className="c-crow"><label className="c-desk-row"><span>New claim</span><textarea className="c-field c-desk-claim" rows={2} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
      <Button variant="filled" type="button" disabled={busy || !title.trim()} onClick={() => void act({ action: 'claim', title })}>Add claim</Button></div>
    <div className="c-crow"><div className="c-desk-row"><span>Export format</span><ChoiceMenu label="Export format" chip value={format} onChange={setFormat} groups={[{ options: EXPORT_FORMATS }]} /></div>
      <Button variant="filled" type="button" disabled={!book || busy || book.claims.length === 0} aria-describedby={book && book.claims.length === 0 ? 'c-research-export-why' : undefined} onClick={() => void exportReport()}>Export notebook</Button></div>
    {/* The engine saves the notebook with its first claim and refuses an export before it (frame 135). */}
    {book && book.claims.length === 0 && <p id="c-research-export-why" className="c-meta">Add a claim first: the notebook is saved with its first claim.</p>}
    <section aria-label="Claims"><h2>Claims</h2>
      {book?.claims.length === 0 && <p className="c-meta">No claims yet. Write a claim above and add it, then link the passages that support or contest it.</p>}
      <ul>{book?.claims.map((item) => <li key={item.id}><Button variant="default" type="button" onClick={() => setSelected(item.id)}>{item.title}</Button> · {item.assessment || 'unverified'}</li>)}</ul>
    </section>
    {claim && <section aria-label={`Claim ${claim.title}`}><h2>{claim.title}</h2>
      <label className="c-desk-row"><span>Draft</span><textarea className="c-field" value={drafts[claim.id] ?? claim.draft} onChange={(event) => setDrafts((current) => ({ ...current, [claim.id]: event.target.value }))} /></label>
      <Button variant="default" type="button" disabled={busy || (drafts[claim.id] ?? claim.draft) === claim.draft} onClick={() => void act({ action: 'draft', id: claim.id, revision: claim.revision, text: drafts[claim.id] ?? claim.draft })}>Save draft</Button>
      <div className="c-desk-row"><span>Assessment</span><ChoiceMenu label="Assessment" chip value={claim.assessment || 'unverified'} disabled={busy}
        onChange={(assessment) => void act({ action: 'assess', id: claim.id, revision: claim.revision, assessment })} groups={[{ options: ASSESSMENTS }]} /></div>
      <h3>Linked citations</h3>
      {claim.citations.length === 0 ? <p className="c-meta">No evidence linked as a citation yet.</p> : <ul>{claim.citations.map((citation, index) => <li key={`${citation.documentId}:${citation.version}:${index}`}>{citation.title}{citation.locator.page ? ` · Page ${citation.locator.page}` : ''} · {citation.locator.span}</li>)}</ul>}
      <h3>Evidence</h3><div className="c-crow"><label className="c-desk-row"><span>Source file</span><input className="c-field" readOnly value={path} placeholder="No file chosen" onClick={() => setChoosingFile(true)} /></label><Button variant="default" type="button" onClick={() => setChoosingFile((value) => !value)}>{choosingFile ? 'Close file picker' : 'Choose from project'}</Button></div>
      {choosingFile && <FileTree project={project} readOnly onOpen={(file) => { setPath(file); setChoosingFile(false); }} />}
      <label className="c-desk-row"><span>First line</span><input className="c-field" inputMode="numeric" pattern="[0-9]*" value={first} onChange={(event) => setFirst(event.target.value)} /></label>
      <label className="c-desk-row"><span>Last line</span><input className="c-field" inputMode="numeric" pattern="[0-9]*" value={last} onChange={(event) => setLast(event.target.value)} /></label>
      <Button variant="default" type="button" disabled={busy || !path.trim() || Number(first) < 1 || Number(last) < Number(first) || Number(last) - Number(first)> 49} onClick={() => void act({ action: 'source', id: claim.id, revision: claim.revision, path, first: Number(first), last: Number(last) })}>Add passage</Button>
      <details><summary>Add a reference manually</summary>
        {(['title', 'author', 'year', 'doi'] as const).map((field) => <label key={field}>{field === 'doi' ? 'DOI' : field[0].toUpperCase() + field.slice(1)} <input className="c-field" value={reference[field]} onChange={(event) => setReference((current) => ({ ...current, [field]: event.target.value }))} /></label>)}
        <Button variant="default" type="button" disabled={busy || !reference.title.trim()} onClick={() => void act({ action: 'import_library', id: claim.id, revision: claim.revision, records: [{ ...reference, title: reference.title.trim() }] })}>Add reference</Button>
      </details>
      <h3>Find references</h3>
      <label className="c-desk-row"><span>Search Crossref</span><input className="c-field" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <Button variant="default" type="button" disabled={busy || !query.trim()} onClick={() => void search()}>Search</Button>
      <Button variant="default" type="button" disabled={busy || !query.trim()} onClick={() => void act({ action: 'save_search', query: query.trim(), remove: false })}>Save search</Button>
      {book?.searches && book.searches.length > 0 && <section aria-label="Saved searches"><h4>Saved searches</h4><ul>{book.searches.map((saved) => <li key={saved}><Button variant="default" type="button" onClick={() => setQuery(saved)}>{saved}</Button> <Button variant="default" type="button" aria-label={`Remove saved search ${saved}`} disabled={busy} onClick={() => void act({ action: 'save_search', query: saved, remove: true })}>Remove</Button></li>)}</ul></section>}
      {results && <div><p className="c-meta">{results.results.length} results</p>{results.results.map((work) => <label key={work.doi}><input type="checkbox" checked={chosen.includes(work.doi)} onChange={(event) => setChosen((current) => event.target.checked ? [...current, work.doi] : current.filter((doi) => doi !== work.doi))} />{work.title} · {work.authors} · {work.year ?? 'Year unknown'} · {work.doi}</label>)}
        <Button variant="default" type="button" disabled={busy || chosen.length === 0} onClick={() => void act({ action: 'import', id: claim.id, revision: claim.revision, search: results.search, dois: chosen })}>Import selected references</Button></div>}
      {claim.sources.map((source, index) => <article key={`${source.documentId}:${source.version}:${index}`}><h4>{source.title}</h4><p className="c-meta">{source.file}{source.locator.page ? ` · Page ${source.locator.page}` : ''} · {source.locator.span}</p><blockquote>{source.excerpt}</blockquote>
        <Button variant="default" type="button" disabled={busy || claim.citations.some((citation) => citation.documentId === source.documentId && citation.version === source.version && citation.locator.span === source.locator.span)} onClick={() => void act({ action: 'cite', id: claim.id, revision: claim.revision, source })}>Link as citation</Button>
        <EvidenceNotes source={source} busy={busy} onSave={(note, tags) => void act({ action: 'annotate', id: claim.id, revision: claim.revision, document: source.documentId, version: source.version, span: source.locator.span, note, tags })} />
      </article>)}
    </section>}
  </section>;
}

function EvidenceNotes({ source, busy, onSave }: { source: Source; busy: boolean; onSave: (note: string, tags: string[]) => void }) {
  const [note, setNote] = useState(source.annotation ?? '');
  const [tags, setTags] = useState((source.tags ?? []).join(', '));
  return <details><summary>Evidence notes</summary>
    <label className="c-desk-row"><span>Note</span><textarea className="c-field" value={note} maxLength={4000} onChange={(event) => setNote(event.target.value)} /></label>
    <label className="c-desk-row"><span>Tags (comma separated)</span><input className="c-field" value={tags} onChange={(event) => setTags(event.target.value)} /></label>
    <Button variant="default" type="button" disabled={busy} onClick={() => onSave(note, tags.split(',').map((tag) => tag.trim()).filter(Boolean))}>Save evidence notes</Button>
  </details>;
}

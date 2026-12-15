'use client';

import { useEffect, useRef, useState } from 'react';
import { request } from '../../lib/runner';
import { FileTree } from './file-tree';
import { Button, Switch } from '@mantine/core';

type Card = { id: string; question: string; expected?: string | null; hint?: string; explanation: string; source?: { file?: string; excerpt?: string; locator?: { span?: string; page?: number } } };
type Grade = { cardId: string; assessment: string; answer: string; reviewDate: string };
type Book = { deck: { title: string; cards: Card[] } | null; attempt: string; grades: Grade[]; review_cards?: Record<string, { due: string; card: Card }>; practice_history?: { question: string; answer?: string; explanation?: string; source?: Card['source']; assessment: string; reviewDate: string }[] };

export function StudentDesk({ project }: { project: string }) {
  const generation = useRef(0);
  const [book, setBook] = useState<Book | null>(null);
  const [path, setPath] = useState('');
  const [choosingFile, setChoosingFile] = useState(false);
  const [first, setFirst] = useState('1');
  const [last, setLast] = useState('10');
  const [quiz, setQuiz] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    generation.current += 1;
    setBusy(false); setChoosingFile(false);
    setBook(null); setError(null); setAnswers({});
    void request<Book>(`projects/${encodeURIComponent(project)}/notebook`, { action: 'list' })
      .then((value) => { if (live) setBook(value); })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; generation.current += 1; };
  }, [project]);
  const act = async (body: object) => {
    if (busy) return;
    const currentGeneration = generation.current;
    setBusy(true); setError(null);
    try { const result = await request<Book>(`projects/${encodeURIComponent(project)}/notebook`, body); if (generation.current === currentGeneration) setBook(result); }
    catch (problem) { if (generation.current === currentGeneration) setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { if (generation.current === currentGeneration) setBusy(false); }
  };
  const today = new Date().toISOString().slice(0, 10);
  const due = book?.review_cards ? Object.values(book.review_cards).filter((entry) => entry.due <= today).length : null;
  return <section aria-label="Student workspace" className="c-desk">
    <h1>Study</h1><p className="c-meta">Create practice cards from a passage in your project, then review your answers and sources.</p>
    {error && <p role="alert" className="c-meta">{error}</p>}
    {!book && !error && <p className="c-meta">Opening study notes…</p>}
    {/* Sweep D4: the source is picked one way, from the project; the field only shows the pick. */}
    <section aria-label="Create practice"><h2>Create practice</h2>
      <div className="c-crow"><label className="c-desk-row"><span>Source file</span><input className="c-field" readOnly value={path} placeholder="No file chosen" onClick={() => setChoosingFile(true)} /></label><Button variant="default" type="button" onClick={() => setChoosingFile((value) => !value)}>{choosingFile ? 'Close file picker' : 'Choose from project'}</Button></div>
      {choosingFile && <FileTree project={project} readOnly onOpen={(file) => { setPath(file); setChoosingFile(false); }} />}
      <label className="c-desk-row"><span>First line</span><input className="c-field" inputMode="numeric" pattern="[0-9]*" value={first} onChange={(event) => setFirst(event.target.value)} /></label>
      <label className="c-desk-row"><span>Last line</span><input className="c-field" inputMode="numeric" pattern="[0-9]*" value={last} onChange={(event) => setLast(event.target.value)} /></label>
      <div className="c-crow"><Switch label="Quiz mode" checked={quiz} onChange={(event) => setQuiz(event.currentTarget.checked)} />
      <span className="c-crow-fill" /><Button variant="filled" type="button" disabled={busy || !path.trim() || Number(first) < 1 || Number(last) < Number(first) || Number(last) - Number(first)> 49} onClick={() => void act({ action: 'practice', path, first: Number(first), last: Number(last), quiz })}>Create practice</Button></div>
    </section>
    {book?.deck && <section aria-label="Practice cards"><h2>{book.deck.title}</h2>
      {due !== null && <p className="c-meta">{due === 1 ? '1 card is due for review today.' : `${due} cards are due for review today.`}</p>}
      <Button variant="default" type="button" disabled={busy} onClick={() => void act({ action: 'review_due', attempt: book.attempt })}>Review due cards</Button>
      <Button variant="default" type="button" disabled={busy} onClick={() => { setAnswers({}); void act({ action: 'restart', attempt: book.attempt }); }}>Restart practice</Button>
      {book.deck.cards.map((card) => {
        const grade = book.grades.find((item) => item.cardId === card.id);
        return <article key={card.id}><h3>{card.question}</h3>{card.hint && <p className="c-meta">{card.hint}</p>}
          {!grade ? <><label className="c-desk-row"><span>Answer</span><input className="c-field" aria-label={`Answer ${card.question}`} value={answers[card.id] ?? ''} onChange={(event) => setAnswers((current) => ({ ...current, [card.id]: event.target.value }))} /></label>
            {card.expected ? <Button variant="default" type="button" disabled={busy || !answers[card.id]?.trim()} onClick={() => void act({ action: 'grade', attempt: book.attempt, card: card.id, assessment: 'review', answer: answers[card.id] })}>Check answer</Button> : (['got-it', 'review'] as const).map((assessment) => <Button variant="default" key={assessment} type="button" disabled={busy || !answers[card.id]?.trim()} onClick={() => void act({ action: 'grade', attempt: book.attempt, card: card.id, assessment, answer: answers[card.id] })}>{assessment === 'got-it' ? 'Got it' : 'Review again'}</Button>)}</>
            : <><p>{grade.assessment === 'got-it' ? 'Got it' : 'Review again'} · Next review {grade.reviewDate}</p><p>{card.explanation}</p><p className="c-meta">{card.source?.file}{card.source?.locator?.page ? ` · Page ${card.source.locator.page}` : ''}{card.source?.locator?.span ? ` · ${card.source.locator.span}` : ''}</p></>}
        </article>;
      })}
    </section>}
    {book?.practice_history && book.practice_history.length > 0 && <section aria-label="Study history"><h2>Study history</h2><ul>{book.practice_history.map((item, index) => <li key={index}><p>{item.question} · {item.assessment === 'got-it' ? 'Got it' : 'Review again'} · Next review {item.reviewDate}</p>{item.answer && <p>Your answer: {item.answer}</p>}{item.explanation && <p>Source explanation: {item.explanation}</p>}{item.source?.file && <p className="c-meta">{item.source.file}{item.source.locator?.page ? ` · Page ${item.source.locator.page}` : ''}{item.source.locator?.span ? ` · ${item.source.locator.span}` : ''}</p>}</li>)}</ul></section>}
  </section>;
}

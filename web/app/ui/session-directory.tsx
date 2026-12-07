'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';

type Session = { id: string; title: string; role: string; model: string; busy: boolean; archived?: boolean; project_id: string | null; cwd?: string; activity?: { state?: string; task?: unknown } };
type Mail = { id: string; from: string; to: string; question: string; status: string; reply?: string | null; at: number };
type Snapshot = { sessions: Session[]; hold: string | null };

export function SessionDirectory({ onOpen, active = true }: { onOpen: (session: string, project: string, title: string) => void; active?: boolean }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [mail, setMail] = useState<Mail[] | null>(null);
  const [project, setProject] = useState('');
  const [sender, setSender] = useState('');
  const [recipient, setRecipient] = useState('');
  const [question, setQuestion] = useState('');
  const [sending, setSending] = useState(false);
  const [filter, setFilter] = useState('');
  const [round, setRound] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    let live = true;
    setError(null);
    void request<Snapshot>('v1/command-center').then((value) => { if (live) setSnapshot(value); })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, [round, active]);
  useEffect(() => {
    if (!active) return;
    if (!project) { setMail(null); return; }
    let live = true;
    setMail(null);
    void request<{ messages: Mail[] }>(`v1/projects/${encodeURIComponent(project)}/mail`).then((value) => { if (live) setMail(value.messages); })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, [project, round, active]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    let polling = false;
    setPollError(null);
    const timer = setInterval(() => {
      if (polling) return;
      polling = true;
      void Promise.all([
        request<Snapshot>('v1/command-center'),
        project ? request<{ messages: Mail[] }>(`v1/projects/${encodeURIComponent(project)}/mail`) : Promise.resolve(null),
      ]).then(([value, messages]) => { if (live) { setSnapshot(value); if (messages) setMail(messages.messages); setPollError(null); } })
        .catch((problem: unknown) => { if (live) setPollError(problem instanceof Error ? problem.message : String(problem)); })
        .finally(() => { polling = false; });
    }, 5000);
    return () => { live = false; clearInterval(timer); };
  }, [project, active]);
  const sessions = snapshot?.sessions.filter((item) => item.title.toLowerCase().includes(filter.toLowerCase())) ?? [];
  const projects = [...new Set(snapshot?.sessions.map((item) => item.project_id).filter((id): id is string => !!id) ?? [])];
  const send = async () => {
    if (!sender || !recipient || !question.trim() || sending) return;
    setSending(true); setError(null);
    try { await request(`chats/${encodeURIComponent(sender)}/ask`, { chat_id: recipient, question, notify_when_idle: true }); setQuestion(''); setProject(snapshot?.sessions.find((item) => item.id === sender)?.project_id ?? ''); setRound((value) => value + 1); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setSending(false); }
  };
  const title = (id: string) => snapshot?.sessions.find((item) => item.id === id)?.title ?? id;
  return <section aria-label="Session directory">
    <h1>Sessions</h1>
    <label>Find session <input className="c-field" type="search" value={filter} onChange={(event) => setFilter(event.target.value)} /></label>
    <Button variant="default" type="button" onClick={() => setRound((value) => value + 1)}>Refresh</Button>
    {error && <p role="alert" className="c-meta">{error}</p>}{pollError && <p role="alert" className="c-meta">Live updates paused: {pollError}</p>}{!snapshot && !error && <p className="c-meta">Reading sessions…</p>}
    {snapshot?.hold && <p className="c-meta">{snapshot.hold}</p>}
    {snapshot && sessions.length === 0 && <p className="c-meta">No matching Pi sessions.</p>}
    <ul>{sessions.map((item) => <li key={item.id}><Button variant="default" type="button" onClick={() => onOpen(item.id, item.project_id ?? 'no-project', item.title)}>{item.title}</Button> · {item.role} · {item.model} · {item.archived ? 'Archived · ' : ''}{item.activity?.state ?? (item.busy ? 'busy' : 'idle')}{typeof item.activity?.task === 'string' ? ` · ${item.activity.task}` : ''}{item.cwd && <div className="c-meta">{item.cwd}</div>}</li>)}</ul>
    <h2>Ask another session</h2>
    <label>From <select className="c-field" value={sender} disabled={sending} onChange={(event) => { setSender(event.target.value); setRecipient(''); }}><option value="">Choose session</option>{snapshot?.sessions.filter((item) => !item.archived && item.project_id).map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
    <label>To <select className="c-field" value={recipient} disabled={sending || !sender} onChange={(event) => setRecipient(event.target.value)}><option value="">Choose session</option>{snapshot?.sessions.filter((item) => !item.archived && item.id !== sender && item.project_id && item.project_id === snapshot.sessions.find((source) => source.id === sender)?.project_id).map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
    <label>Message <textarea className="c-field" value={question} maxLength={8000} onChange={(event) => setQuestion(event.target.value)} /></label>
    <Button variant="default" type="button" disabled={sending || !sender || !recipient || !question.trim()} onClick={() => void send()}>Send to session</Button>
    <h2>Session messages</h2><label>Project <select className="c-field" value={project} onChange={(event) => setProject(event.target.value)}><option value="">Choose project</option>{projects.map((id) => <option key={id} value={id}>{snapshot?.sessions.find((item) => item.project_id === id)?.cwd ?? id}</option>)}</select></label>
    {project && mail === null && !error && <p className="c-meta">Reading messages…</p>}
    {mail?.length === 0 && <p className="c-meta">No messages in this project.</p>}
    {mail?.map((message) => <article key={message.id}><p><Button variant="default" type="button" onClick={() => onOpen(message.from, project || 'no-project', title(message.from))}>{title(message.from)}</Button> → <Button variant="default" type="button" onClick={() => onOpen(message.to, project || 'no-project', title(message.to))}>{title(message.to)}</Button> · {message.status}</p>
      <p>{message.question}</p>{message.reply && <blockquote>{message.reply}</blockquote>}
    </article>)}
  </section>;
}

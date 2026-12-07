'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';

type Chat = { id: string; title: string; archived?: boolean };
type Timeline = { events: { at: number; chat: string; title: string; job: string; prompt: string }[]; diagnostics: string[]; truncated: boolean };
type Job = { id: string; prompt: string; cron: string; timezone: string; recurring: boolean; paused: boolean; due_at_ms?: number | null; expires_at_ms?: number | null };

export function SchedulesSettings() {
  const [chats, setChats] = useState<Chat[]>([]);
  const [chat, setChat] = useState('');
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [registry, setRegistry] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('');
  const [cron, setCron] = useState('');
  const [timezone, setTimezone] = useState('');
  const [recurring, setRecurring] = useState(true);
  const [days, setDays] = useState('7');
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void request<{ chats: Chat[] }>('state').then((result) => { if (live) setChats(result.chats.filter((item) => !item.archived)); })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!chat) { setJobs(null); return; }
    let live = true;
    setJobs(null); setRegistry(null); setError(null);
    void request<{ jobs: Job[]; registry?: string }>(`chats/${encodeURIComponent(chat)}/schedules`).then((result) => { if (live) { setJobs(result.jobs); setRegistry(result.registry ?? null); } })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, [chat]);
  const showTimeline = async () => {
    setBusy(true); setError(null);
    try { setTimeline(await request<Timeline>('schedules/timeline')); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); }
  };
  const act = async (body: { action: string } & Record<string, unknown>) => {
    if (!chat || busy) return;
    setBusy(true); setError(null);
    try { const result = await request<{ jobs: Job[] }>(`chats/${encodeURIComponent(chat)}/schedules`, body); setJobs(result.jobs); setRemoving(null); if (body.action === 'create') { setPrompt(''); setCron(''); } }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); }
  };
  return <section className="c-controls" aria-label="Schedules">
    <Button variant="default" type="button" disabled={busy} onClick={() => void showTimeline()}>Show next 24 hours</Button>
    {timeline && <section aria-label="Upcoming schedules"><h3 className="c-group-label">Next 24 hours</h3>
      {timeline.events.length === 0 && <p className="c-meta">No scheduled deliveries.</p>}
      <ul>{timeline.events.map((event, index) => <li key={`${event.job}:${event.at}:${index}`}>{new Date(event.at).toLocaleString()} · {event.title} · {event.prompt}</li>)}</ul>
      {timeline.truncated && <p className="c-meta">More deliveries were omitted.</p>}
      {timeline.diagnostics.map((message, index) => <p className="c-meta" key={index}>{message}</p>)}
    </section>}
    <label className="c-field-row">Chat <select className="c-field" aria-label="Chat" value={chat} disabled={busy} onChange={(event) => setChat(event.target.value)}>
      <option value="">Choose chat</option>{chats.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
    </select></label>
    {error && <p role="alert" className="c-meta">{error}</p>}
    {chat && !jobs && !error && <p className="c-meta">Reading schedules…</p>}
    {registry && <p className="c-meta">Registry <code>{registry}</code></p>}
    {jobs?.length === 0 && <p className="c-meta">No schedules for this chat.</p>}
    {jobs?.map((job) => <section key={job.id} aria-label={job.prompt}>
      <p><b>{job.prompt}</b></p><p className="c-meta">{job.cron} · {job.timezone} · {job.paused ? 'Paused' : 'Active'}{job.due_at_ms ? ` · Next ${new Date(job.due_at_ms).toLocaleString()}` : ''}</p>
      <Button variant="default" type="button" disabled={busy} onClick={() => void act({ action: 'pause', id: job.id, paused: !job.paused })}>{job.paused ? 'Resume' : 'Pause'}</Button>
      <Button variant="default" type="button" disabled={busy} onClick={() => setRemoving(job.id)}>Delete</Button>
    </section>)}
    {removing && <div role="dialog" aria-modal="true" aria-label="Delete schedule"><p>Delete this schedule?</p>
      <Button variant="default" type="button" onClick={() => setRemoving(null)}>Cancel</Button>
      <Button variant="default" type="button" disabled={busy} onClick={() => void act({ action: 'delete', id: removing })}>Delete schedule</Button></div>}
    {chat && <div><h3 className="c-group-label">New schedule</h3>
      <label>Prompt <textarea className="c-field" value={prompt} maxLength={8000} onChange={(event) => setPrompt(event.target.value)} /></label>
      <label className="c-field-row">Cron or interval <input className="c-field" placeholder="@every 3600s" value={cron} onChange={(event) => setCron(event.target.value)} /></label>
      <label className="c-field-row">Timezone <input className="c-field" placeholder="System timezone" value={timezone} onChange={(event) => setTimezone(event.target.value)} /></label>
      <label><input type="checkbox" checked={recurring} onChange={(event) => setRecurring(event.target.checked)} /> Recurring</label>
      {recurring && <label className="c-field-row">Expires after days <input className="c-field" type="number" min="1" value={days} onChange={(event) => setDays(event.target.value)} /></label>}
      <Button variant="default" type="button" disabled={busy || !prompt.trim() || !cron.trim() || (recurring && (!Number.isInteger(Number(days)) || Number(days) < 1))} onClick={() => void act({ action: 'create', prompt, cron, timezone: timezone.trim() || null, recurring, expires_after_days: recurring ? Number(days) : null })}>Create schedule</Button>
    </div>}
  </section>;
}

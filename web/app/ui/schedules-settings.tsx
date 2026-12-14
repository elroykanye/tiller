'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { Actions, Choice, Danger, Field, LongText, Num, Sub, Text, Toggle, when } from './settings-parts';

type Chat = { id: string; title: string; archived?: boolean };
type Timeline = { events: { at: number; chat: string; title: string; job: string; prompt: string }[]; diagnostics: string[]; truncated: boolean };
type Job = { id: string; prompt: string; cron: string; timezone: string; recurring: boolean; paused: boolean; due_at_ms?: number | null; expires_at_ms?: number | null };

export function SchedulesSettings({ chat: given }: { chat?: string } = {}) {
  const [chats, setChats] = useState<Chat[]>([]);
  const [own, setOwn] = useState('');
  const chat = given ?? own;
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
    if (given !== undefined) return;
    let live = true;
    void request<{ chats: Chat[] }>('state').then((result) => { if (live) setChats(result.chats.filter((item) => !item.archived)); })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, [given]);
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
  // The chat comes first, its schedules and the new-schedule form under it; the 24-hour view across every chat is its own
  // section at the end, so the button no longer sits above the picker it does not depend on (sweep c5363ff S7).
  return <section className="c-controls" aria-label="Schedules">
    {given === undefined && <Field label="Chat"><Choice label="Chat" value={chat} placeholder="Choose a chat" disabled={busy} onChange={setOwn} data={chats.map((item) => ({ value: item.id, label: item.title }))} /></Field>}
    {!chat && given !== undefined && <p className="c-meta">Choose a chat above to see and add its schedules.</p>}
    {error && <p role="alert" className="c-meta">{error}</p>}
    {chat && !jobs && !error && <p className="c-meta">Reading schedules…</p>}
    {registry && <p className="c-meta">Registry <code>{registry}</code></p>}
    {jobs?.length === 0 && <p className="c-meta">No schedules for this chat.</p>}
    {jobs?.map((job) => <section key={job.id} aria-label={job.prompt} className="c-sgroup">
      <p><b>{job.prompt}</b></p><p className="c-meta">{job.cron} · {job.timezone} · {job.paused ? 'Paused' : 'Active'}{job.due_at_ms ? ` · Next ${when(job.due_at_ms)}` : ''}</p>
      <Actions><Button variant="default" type="button" disabled={busy} onClick={() => void act({ action: 'pause', id: job.id, paused: !job.paused })}>{job.paused ? 'Resume' : 'Pause'}</Button>
      <Button variant="default" type="button" disabled={busy} onClick={() => setRemoving(job.id)}>Delete</Button></Actions>
    </section>)}
    {removing && <div role="dialog" aria-modal="true" aria-label="Delete schedule"><p>Delete this schedule?</p>
      <Actions><Button variant="default" type="button" onClick={() => setRemoving(null)}>Cancel</Button>
      <Danger disabled={busy} onClick={() => void act({ action: 'delete', id: removing })}>Delete schedule</Danger></Actions></div>}
    {chat && <div><Sub>New schedule</Sub>
      <Field label="Prompt"><LongText label="Prompt" value={prompt} maxLength={8000} onChange={setPrompt} /></Field>
      <Field label="Cron or interval"><Text label="Cron or interval" placeholder="@every 3600s" value={cron} onChange={setCron} /></Field>
      <Field label="Timezone"><Text label="Timezone" placeholder="System timezone" value={timezone} onChange={setTimezone} /></Field>
      <Field label="Recurring"><Toggle label="Recurring" checked={recurring} onChange={setRecurring} /></Field>
      {recurring && <Field label="Expires after"><Num label="Expires after days" value={days === '' ? undefined : Number(days)} min={1} unit="days" onChange={(v) => setDays(v === undefined ? '' : String(v))} /></Field>}
      <Actions><Button variant="filled" type="button" disabled={busy || !prompt.trim() || !cron.trim() || (recurring && (!Number.isInteger(Number(days)) || Number(days) < 1))} onClick={() => void act({ action: 'create', prompt, cron, timezone: timezone.trim() || null, recurring, expires_after_days: recurring ? Number(days) : null })}>Create schedule</Button></Actions>
    </div>}
    <Sub>Next 24 hours, every chat</Sub>
    <Actions><Button variant="default" type="button" disabled={busy} onClick={() => void showTimeline()}>Show next 24 hours</Button></Actions>
    {timeline && <section aria-label="Upcoming schedules">
      {timeline.events.length === 0 && <p className="c-meta">No scheduled deliveries.</p>}
      <ul>{timeline.events.map((event, index) => <li key={`${event.job}:${event.at}:${index}`}>{when(event.at)} · {event.title} · {event.prompt}</li>)}</ul>
      {timeline.truncated && <p className="c-meta">More deliveries were omitted.</p>}
      {timeline.diagnostics.map((message, index) => <p className="c-meta" key={index}>{message}</p>)}
    </section>}
  </section>;
}

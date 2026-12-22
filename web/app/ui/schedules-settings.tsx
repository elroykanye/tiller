'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { Actions, Choice, Danger, Field, LongText, Num, Sub, Text, Toggle, when } from './settings-parts';
import { clearSubmittedDraft, useSetupDraft } from './setup-draft';
import { boundedSettingsRead } from './settings-read';

type Chat = { id: string; title: string; archived?: boolean };
type Timeline = { events: { at: number; chat: string; title: string; job: string; prompt: string }[]; diagnostics: string[]; truncated: boolean };
type Job = { id: string; prompt: string; cron: string; timezone: string; recurring: boolean; paused: boolean; due_at_ms?: number | null; expires_at_ms?: number | null; last_delivered_at_ms?: number | null };
function jobStatus(job: Job) {
  if (job.expires_at_ms != null && job.expires_at_ms <= Date.now()) return 'Expired';
  if (!job.recurring && job.last_delivered_at_ms != null) return 'Completed';
  return job.paused ? 'Paused' : 'Active';
}
type ScheduleOperation = { pending: boolean; action: string; message: string; error?: string };
const operations = new Map<string, ScheduleOperation>();
const listeners = new Set<() => void>();
function setOperation(chat: string, operation: ScheduleOperation) {
  operations.set(chat, operation);
  listeners.forEach((listener) => listener());
}
function useOperation(chat: string) {
  const subscribe = useCallback((listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, []);
  const snapshot = useCallback(() => operations.get(chat) ?? null, [chat]);
  return useSyncExternalStore(subscribe, snapshot, () => null);
}

export function SchedulesSettings({ chat: given }: { chat?: string } = {}) {
  const [chats, setChats] = useState<Chat[]>([]);
  const [chatsError, setChatsError] = useState<string | null>(null);
  const [chatsLoading, setChatsLoading] = useState(given === undefined);
  const [chatsRound, setChatsRound] = useState(0);
  const [own, setOwn] = useState('');
  const chat = given ?? own;
  const operation = useOperation(chat);
  const [jobList, setJobList] = useState<{ chat: string; round: number; operation: ScheduleOperation | null; jobs: Job[]; registry: string | null } | null>(null);
  const [draft, setDraft] = useSetupDraft('schedule-drafts');
  const key = (field: string) => JSON.stringify([chat, field]);
  const setField = (field: string, value: string) => setDraft((previous) => ({ ...previous, [key(field)]: value }));
  const prompt = draft[key('prompt')] ?? '';
  const cron = draft[key('cron')] ?? '';
  const timezone = draft[key('timezone')] ?? '';
  const recurring = draft[key('recurring')] !== 'false';
  const days = draft[key('days')] ?? '7';
  const dailyTime = draft[key('dailyTime')] ?? '09:00';
  const validDailyTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(dailyTime);
  const promptBytes = new TextEncoder().encode(prompt).length;
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const [timelineStale, setTimelineStale] = useState(false);
  const [timelineError, setTimelineError] = useState<string | null>(null);
  const showTimelineError = useCallback((node: HTMLParagraphElement | null) => { node?.scrollIntoView?.({ block: 'nearest' }); }, []);
  const [removing, setRemoving] = useState<{ chat: string; id: string } | null>(null);
  const [timelineBusy, setTimelineBusy] = useState(false);
  const busy = timelineBusy || !!operation?.pending;
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const currentList = jobList && jobList.chat === chat && jobList.round === round && jobList.operation === operation ? jobList : null;
  const jobs = currentList?.jobs ?? null;
  const registry = currentList?.registry ?? null;
  useEffect(() => {
    if (given !== undefined) return;
    let live = true;
    setChatsLoading(true); setChatsError(null);
    void boundedSettingsRead<{ chats: Chat[] }>('state').then((result) => { if (live) setChats(result.chats.filter((item) => !item.archived)); })
      .catch((problem: unknown) => { if (live) setChatsError(problem instanceof Error ? problem.message : String(problem)); })
      .finally(() => { if (live) setChatsLoading(false); });
    return () => { live = false; };
  }, [given, chatsRound]);
  useEffect(() => {
    if (!chat) { setJobList(null); return; }
    let live = true;
    setJobList(null); setError(null); setRemoving(null);
    if (operation?.pending) return () => { live = false; };
    void boundedSettingsRead<{ jobs: Job[]; registry?: string }>(`chats/${encodeURIComponent(chat)}/schedules`).then((result) => { if (live) setJobList({ chat, round, operation, jobs: result.jobs, registry: result.registry ?? null }); })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, [chat, round, operation]);
  const showTimeline = async () => {
    setTimelineBusy(true); setTimelineError(null);
    try { setTimeline(await boundedSettingsRead<Timeline>('schedules/timeline')); setTimelineStale(false); }
    catch (problem) { setTimelineStale(true); setTimelineError(`Could not refresh the upcoming schedule timeline: ${problem instanceof Error ? problem.message : String(problem)}`); }
    finally { setTimelineBusy(false); }
  };
  const act = async (body: { action: string } & Record<string, unknown>) => {
    if (!chat || timelineBusy || operations.get(chat)?.pending) return;
    // Even a failed response can follow a change that the service applied.
    if (timeline) setTimelineStale(true);
    const message = body.action === 'create' ? 'Schedule created.' : body.action === 'delete' ? 'Schedule deleted.' : body.paused ? 'Schedule paused.' : 'Schedule resumed.';
    setOperation(chat, { pending: true, action: body.action, message: body.action === 'create' ? 'Creating schedule…' : body.action === 'delete' ? 'Deleting schedule…' : body.paused ? 'Pausing schedule…' : 'Resuming schedule…' });
    setError(null); setRemoving(null);
    try {
      await request<{ jobs: Job[] }>(`chats/${encodeURIComponent(chat)}/schedules`, body);
      if (body.action === 'create') setDraft((previous) => clearSubmittedDraft(previous, draft, [JSON.stringify([chat, 'prompt']), JSON.stringify([chat, 'cron'])]));
      setOperation(chat, { pending: false, action: body.action, message });
    }
    catch (problem) {
      const reason = problem instanceof Error ? problem.message : String(problem);
      setOperation(chat, { pending: false, action: body.action, message: 'Schedule action failed.', error: reason });
    }
  };
  // The chat comes first, its schedules and the new-schedule form under it; the 24-hour view across every chat is its own
  // section at the end, so the button no longer sits above the picker it does not depend on (sweep c5363ff S7).
  return <section className="c-controls" aria-label="Schedules">
    {given === undefined && <Field label="Chat"><Choice label="Chat" value={chat} placeholder="Choose a chat" disabled={busy} onChange={setOwn} data={chats.map((item) => ({ value: item.id, label: item.title }))} /></Field>}
    {given === undefined && chatsLoading && <p className="c-meta">Loading chats…</p>}
    {given === undefined && chatsError && <><p role="alert" className="c-meta">Could not load chats: {chatsError}</p><Button variant="default" type="button" onClick={() => setChatsRound((value) => value + 1)}>Retry loading chats</Button></>}
    {given === undefined && !chatsLoading && !chatsError && chats.length === 0 && <p className="c-meta">No available chats. Start a chat to create schedules.</p>}
    {!chat && given !== undefined && <p className="c-meta">Start or select a chat to see and add its schedules.</p>}
    {error && <p role="alert" className="c-meta">{error}</p>}
    {operation && <p role={operation.error ? 'alert' : 'status'} className="c-meta">{operation.error ? `${operation.message} ${operation.error} Check schedules before retrying.` : operation.message}</p>}
    {chat && <Actions><Button variant="default" type="button" disabled={busy} onClick={() => setRound((value) => value + 1)}>Refresh schedules</Button></Actions>}
    {chat && !jobs && !error && !operation?.pending && <p className="c-meta">Reading schedules…</p>}
    {registry && <details><summary>Schedule storage details</summary><p className="c-meta">Registry <code>{registry}</code></p></details>}
    {jobs?.length === 0 && <p className="c-meta">No schedules for this chat.</p>}
    {jobs?.map((job) => <section key={job.id} aria-label={job.prompt} className="c-sgroup">
      <p><b>{job.prompt}</b></p><p className="c-meta">{job.cron} · {job.timezone} · {jobStatus(job)}{job.due_at_ms ? ` · Next ${when(job.due_at_ms)} (your local time)` : ''}</p>
      <Actions>{(jobStatus(job) === 'Active' || jobStatus(job) === 'Paused') && <Button variant="default" type="button" disabled={busy} onClick={() => void act({ action: 'pause', id: job.id, paused: !job.paused })}>{job.paused ? 'Resume' : 'Pause'}</Button>}
      <Button variant="default" type="button" disabled={busy} onClick={() => setRemoving({ chat, id: job.id })}>Delete</Button></Actions>
    </section>)}
    {removing?.chat === chat && <div role="dialog" aria-modal="true" aria-label="Delete schedule"><p>Delete this schedule?</p>
      <Actions><Button variant="default" type="button" onClick={() => setRemoving(null)}>Cancel</Button>
      <Danger disabled={busy || !jobs} onClick={() => void act({ action: 'delete', id: removing.id })}>Delete schedule</Danger></Actions></div>}
    {chat && <div><Sub>New schedule</Sub>
      <Field label="Prompt" hint={`${promptBytes.toLocaleString()} / 8,000 bytes`}><LongText label="Prompt" value={prompt} maxLength={8000} disabled={busy} onChange={(value) => setField('prompt', value)} /></Field>
      {promptBytes > 8000 && <p className="c-meta" role="alert">The prompt is over 8,000 bytes. Shorten it before creating the schedule.</p>}
      <Field label="Quick schedule" hint="Choose a common schedule or enter your own expression below."><Actions><Button variant="default" type="button" disabled={busy} onClick={() => setField('cron', '@every 3600s')}>Every hour</Button><Button variant="default" type="button" disabled={busy} onClick={() => setField('cron', '@every 86400s')}>Every 24 hours</Button></Actions></Field>
      <Field label="Daily at" hint="24-hour time in the timezone below"><div className="c-sinline"><Text label="Daily time" placeholder="HH:MM" maxLength={5} value={dailyTime} disabled={busy} onChange={(value) => setField('dailyTime', value)} /><Button variant="default" type="button" disabled={busy || !validDailyTime} onClick={() => { const [hour, minute] = dailyTime.split(':').map(Number); setField('cron', `${minute} ${hour} * * *`); }}>Use daily time</Button></div></Field>
      {!validDailyTime && <p className="c-meta">Enter a daily time in 24-hour HH:MM format.</p>}
      <Field label="Cron or interval" hint="Use the shortcuts above or enter five cron fields or an interval such as @every 3600s."><Text label="Cron or interval" placeholder="@every 3600s" value={cron} disabled={busy} onChange={(value) => setField('cron', value)} /></Field>
      <Field label="Timezone" hint="Leave blank for the system timezone, or enter an IANA name such as Europe/Paris."><Text label="Timezone" placeholder="System timezone" value={timezone} disabled={busy} onChange={(value) => setField('timezone', value)} /></Field>
      <Field label="Recurring"><Toggle label="Recurring" checked={recurring} disabled={busy} onChange={(value) => setField('recurring', String(value))} /></Field>
      {recurring && <Field label="Expires after"><Num label="Expires after days" value={days === '' ? undefined : Number(days)} min={1} unit="days" disabled={busy} onChange={(v) => setField('days', v === undefined ? '' : String(v))} /></Field>}
      <Actions><Button variant="filled" type="button" disabled={busy || !jobs || !prompt.trim() || promptBytes > 8000 || !cron.trim() || (recurring && (!Number.isInteger(Number(days)) || Number(days) < 1))} onClick={() => void act({ action: 'create', prompt, cron, timezone: timezone.trim() || null, recurring, expires_after_days: recurring ? Number(days) : null })}>Create schedule</Button></Actions>
      {operation?.action === 'create' && <p aria-hidden="true" className="c-meta">{operation.error ? `${operation.message} ${operation.error} Check schedules before retrying.` : operation.message}</p>}
    </div>}
    <Sub>Next 24 hours, every chat</Sub>
    <p className="c-meta">Delivery times below are shown in your local timezone.</p>
    <Actions><Button variant="default" type="button" disabled={busy} onClick={() => void showTimeline()}>{timeline ? 'Refresh next 24 hours' : 'Show next 24 hours'}</Button></Actions>
    {timelineBusy && <p role="status" className="c-meta">Checking upcoming schedules…</p>}
    {timelineError && <p ref={showTimelineError} role="alert" className="c-meta">{timelineError}</p>}
    {timeline && <section aria-label="Upcoming schedules">
      {timelineStale && <p role="status" className="c-meta">This timeline may be out of date. Refresh it to see upcoming deliveries.</p>}
      {timeline.events.length === 0 && <p className="c-meta">No scheduled deliveries.</p>}
      <ul>{timeline.events.map((event, index) => <li key={`${event.job}:${event.at}:${index}`}>{when(event.at)} · {event.title} · {event.prompt}</li>)}</ul>
      {timeline.truncated && <p className="c-meta">More deliveries were omitted.</p>}
      {timeline.diagnostics.map((message, index) => <p className="c-meta" key={index}>{message}</p>)}
    </section>}
  </section>;
}

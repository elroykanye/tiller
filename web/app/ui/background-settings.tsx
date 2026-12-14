'use client';

import { useEffect, useState } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { Actions, Choice, Danger, Field, Text } from './settings-parts';

type Chat = { id: string; title: string; archived?: boolean };
type Task = { task_id: string; script: string; phase: string; elapsed_ms: number; status?: { success: boolean; code: number | null; stopped: boolean } | null };
type Output = { text: string; truncated: boolean; phase: string };

/** "3 min 20 s" instead of a raw millisecond count. */
const formatElapsed = (ms: number) => { const s = Math.round(ms / 1000); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`; };

export function BackgroundSettings({ chat: given }: { chat?: string } = {}) {
  const [chats, setChats] = useState<Chat[]>([]);
  const [own, setOwn] = useState('');
  const chat = given ?? own;
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [output, setOutput] = useState<{ id: string; value: Output } | null>(null);
  const [command, setCommand] = useState('');
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (given !== undefined) return;
    let live = true;
    void request<{ chats: Chat[] }>('state').then((value) => { if (live) setChats(value.chats.filter((item) => !item.archived)); })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, [given]);
  useEffect(() => {
    if (!chat) { setTasks(null); return; }
    let live = true;
    setError(null); setOutput(null); setTasks(null);
    void request<{ tasks: Task[] }>(`chats/${encodeURIComponent(chat)}/background`)
      .then((value) => { if (live) setTasks(value.tasks); })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, [chat, round]);
  const act = async (body: object, operation: 'start' | 'stop' | 'output', id?: string) => {
    if (!chat || busy) return;
    setBusy(true); setError(null);
    try {
      const result = await request<Output>(`chats/${encodeURIComponent(chat)}/background`, body);
      if (operation === 'output' && id) setOutput({ id, value: result });
      else { if (operation === 'start') setCommand(''); setStopping(null); setRound((value) => value + 1); }
    } catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); }
  };
  return <section className="c-controls" aria-label="Background tasks">
    {given === undefined && <Field label="Chat"><Choice label="Chat" value={chat} placeholder="Choose a chat" disabled={busy} onChange={setOwn} data={chats.map((item) => ({ value: item.id, label: item.title }))} /></Field>}
    {!chat && given !== undefined && <p className="c-meta">Choose a chat above to see its background tasks.</p>}
    {error && <p role="alert" className="c-meta">{error}</p>}
    {chat && <Button variant="default" type="button" disabled={busy} onClick={() => setRound((value) => value + 1)}>Refresh tasks</Button>}
    {chat && !tasks && !error && <p className="c-meta">Reading tasks…</p>}
    {tasks?.length === 0 && <p className="c-meta">No background tasks for this chat.</p>}
    {tasks?.map((task) => <section key={task.task_id} aria-label={task.script}>
      <p><code>{task.script}</code> · {task.phase} · {formatElapsed(task.elapsed_ms)}{task.status ? ` · ${task.status.stopped ? 'Stopped' : task.status.success ? 'Succeeded' : `Exit ${task.status.code ?? 'unknown'}`}` : ''}</p>
      <Actions><Button variant="default" type="button" disabled={busy} onClick={() => void act({ action: 'output', task_id: task.task_id }, 'output', task.task_id)}>Show output</Button>
      {(task.phase === 'Starting' || task.phase === 'Running') && <Button variant="default" type="button" disabled={busy} onClick={() => setStopping(task.task_id)}>Stop</Button>}</Actions>
      {output?.id === task.task_id && <div><pre className="c-diff-text">{output.value.text}</pre>{output.value.truncated && <p className="c-meta">Showing the end of the output.</p>}</div>}
    </section>)}
    {stopping && <div role="dialog" aria-modal="true" aria-label="Stop background task"><p>Stop this task and its child processes?</p>
      <Actions><Button variant="default" type="button" onClick={() => setStopping(null)}>Cancel</Button>
      <Danger disabled={busy} onClick={() => void act({ action: 'stop', task_id: stopping }, 'stop')}>Stop task</Danger></Actions></div>}
    {chat && <Field label="New task" hint="Runs in this chat's project."><div className="c-sinline"><Text label="Command in this chat's project" value={command} onChange={setCommand} />
      <Button variant="default" type="button" disabled={busy || !command.trim()} onClick={() => void act({ action: 'start', command }, 'start')}>Start background task</Button></div></Field>}
  </section>;
}

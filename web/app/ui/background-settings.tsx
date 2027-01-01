'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { request } from '../../lib/runner';
import { Button } from '@mantine/core';
import { Actions, Choice, Danger, Field, Text } from './settings-parts';
import { clearSubmittedDraft, useSetupDraft } from './setup-draft';
import { boundedSettingsRead } from './settings-read';

type Chat = { id: string; title: string; archived?: boolean };
type Task = { task_id: string; script: string; phase: string; elapsed_ms: number; warning?: string | null; status?: { success: boolean; code: number | null; stopped: boolean } | null };
type Output = { text: string; truncated: boolean; phase: string };
type TaskAction = { pending: boolean; action: 'start' | 'stop'; message: string; error?: string };
const actions = new Map<string, TaskAction>();
const listeners = new Set<() => void>();
function setAction(chat: string, action: TaskAction) { actions.set(chat, action); listeners.forEach((listener) => listener()); }
function useAction(chat: string) {
  const subscribe = useCallback((listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, []);
  const snapshot = useCallback(() => actions.get(chat) ?? null, [chat]);
  return useSyncExternalStore(subscribe, snapshot, () => null);
}

/** "3 min 20 s" instead of a raw millisecond count. */
const formatElapsed = (ms: number) => { const s = Math.round(ms / 1000); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`; };
const phaseLabel = (phase: string) => ({ starting: 'Waiting for first output', running: 'Running', exited: 'Exited', exited_silent: 'Exited without output', unknown: 'Outcome unknown' } as Record<string, string>)[phase] ?? phase;

export function BackgroundSettings({ chat: given }: { chat?: string } = {}) {
  const [chats, setChats] = useState<Chat[]>([]);
  const [chatsError, setChatsError] = useState<string | null>(null);
  const [chatsLoading, setChatsLoading] = useState(given === undefined);
  const [chatsRound, setChatsRound] = useState(0);
  const [own, setOwn] = useState('');
  const chat = given ?? own;
  const action = useAction(chat);
  const current = useRef({ chat, epoch: 0 });
  if (current.current.chat !== chat) current.current = { chat, epoch: current.current.epoch + 1 };
  const [taskList, setTaskList] = useState<{ chat: string; round: number; action: TaskAction | null; tasks: Task[] } | null>(null);
  const [output, setOutput] = useState<{ chat: string; id: string; value: Output; updateFailed?: boolean } | null>(null);
  const outputSequence = useRef(0);
  const [draft, setDraft] = useSetupDraft('background-command-drafts');
  const command = draft[chat] ?? '';
  const [outputBusy, setOutputBusy] = useState(false);
  const outputManualPending = useRef(false);
  const busy = outputBusy || !!action?.pending;
  const [stopping, setStopping] = useState<{ chat: string; id: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const tasks = taskList && taskList.chat === chat && taskList.round === round && taskList.action === action ? taskList.tasks : null;
  useEffect(() => { outputSequence.current += 1; setOutput(null); }, [chat]);
  useEffect(() => {
    if (given !== undefined) return;
    let live = true;
    setChatsLoading(true); setChatsError(null);
    void boundedSettingsRead<{ chats: Chat[] }>('state').then((value) => { if (live) setChats(value.chats.filter((item) => !item.archived)); })
      .catch((problem: unknown) => { if (live) setChatsError(problem instanceof Error ? problem.message : String(problem)); })
      .finally(() => { if (live) setChatsLoading(false); });
    return () => { live = false; };
  }, [given, chatsRound]);
  useEffect(() => {
    if (!chat) { setTaskList(null); return; }
    let live = true;
    setError(null); setTaskList(null); setStopping(null);
    if (action?.pending) return () => { live = false; };
    void boundedSettingsRead<{ tasks: Task[] }>(`chats/${encodeURIComponent(chat)}/background`)
      .then((value) => { if (live) setTaskList({ chat, round, action, tasks: value.tasks }); })
      .catch((problem: unknown) => { if (live) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => { live = false; };
  }, [chat, round, action]);
  const hasActiveTask = !!tasks?.some((task) => task.phase === 'starting' || task.phase === 'running');
  useEffect(() => {
    if (!chat || !hasActiveTask || action?.pending) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const value = await boundedSettingsRead<{ tasks: Task[] }>(`chats/${encodeURIComponent(chat)}/background`);
        if (live) setTaskList({ chat, round, action, tasks: value.tasks });
      } catch {
        // Keep the last known state and retry; the manual refresh still reports errors.
      }
      if (live) timer = setTimeout(() => void refresh(), 1_000);
    };
    timer = setTimeout(() => void refresh(), 1_000);
    return () => { live = false; clearTimeout(timer); };
  }, [chat, round, action, hasActiveTask]);
  const outputId = output?.chat === chat ? output.id : null;
  const outputActive = !!outputId && (output?.value.phase === 'starting' || output?.value.phase === 'running');
  useEffect(() => {
    if (!chat || !outputId || !outputActive || outputBusy) return;
    let live = true;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      if (outputManualPending.current) {
        if (live) timer = setTimeout(() => void refresh(), 1_000);
        return;
      }
      const sequence = ++outputSequence.current;
      try {
        const value = await boundedSettingsRead<Output>(`chats/${encodeURIComponent(chat)}/background`, { action: 'output', task_id: outputId }, controller.signal);
        if (live && sequence === outputSequence.current) setOutput((previous) =>
          previous?.chat === chat && previous.id === outputId ? { chat, id: outputId, value } : previous);
      } catch {
        if (live && sequence === outputSequence.current) setOutput((previous) =>
          previous?.chat === chat && previous.id === outputId ? { ...previous, updateFailed: true } : previous);
      }
      if (live) timer = setTimeout(() => void refresh(), 1_000);
    };
    timer = setTimeout(() => void refresh(), 1_000);
    return () => { live = false; clearTimeout(timer); controller.abort(); };
  }, [chat, outputId, outputActive, outputBusy]);
  const act = async (body: object, operation: 'start' | 'stop' | 'output', id?: string) => {
    if (!chat || outputBusy || actions.get(chat)?.pending) return;
    const epoch = current.current.epoch;
    const sequence = operation === 'output' ? ++outputSequence.current : 0;
    if (operation === 'output') { outputManualPending.current = true; setOutputBusy(true); }
    else setAction(chat, { pending: true, action: operation, message: operation === 'start' ? 'Starting background task…' : 'Stopping background task…' });
    setError(null);
    try {
      const path = `chats/${encodeURIComponent(chat)}/background`;
      const result = operation === 'output' ? await boundedSettingsRead<Output>(path, body) : await request<Output>(path, body);
      if (operation === 'start') setDraft((previous) => clearSubmittedDraft(previous, draft, [chat]));
      if (operation === 'output') { if (current.current.epoch === epoch && sequence === outputSequence.current && id) setOutput({ chat, id, value: result }); }
      else setAction(chat, { pending: false, action: operation, message: operation === 'start' ? 'Background task started.' : 'Background task stopped.' });
    } catch (problem) {
      const reason = problem instanceof Error ? problem.message : String(problem);
      if (operation === 'output') { if (current.current.epoch === epoch) setError(`Could not refresh task output: ${reason}`); }
      else setAction(chat, { pending: false, action: operation, message: 'Background task action failed.', error: reason });
    }
    finally { if (operation === 'output') { outputManualPending.current = false; setOutputBusy(false); } }
  };
  return <section className="c-controls" aria-label="Background tasks">
    {given === undefined && <Field label="Chat"><Choice label="Chat" value={chat} placeholder="Choose a chat" disabled={busy} onChange={setOwn} data={chats.map((item) => ({ value: item.id, label: item.title }))} /></Field>}
    {given === undefined && chatsLoading && <p className="c-meta">Loading chats…</p>}
    {given === undefined && chatsError && <><p role="alert" className="c-meta">Could not load chats: {chatsError}</p><Button variant="default" type="button" onClick={() => setChatsRound((value) => value + 1)}>Retry loading chats</Button></>}
    {given === undefined && !chatsLoading && !chatsError && chats.length === 0 && <p className="c-meta">No available chats. Start a chat to use background tasks.</p>}
    {!chat && given !== undefined && <p className="c-meta">Start or select a chat to see its background tasks.</p>}
    {error && <p role="alert" className="c-meta">{error}</p>}
    {outputBusy && <p role="status" className="c-meta">Checking task output…</p>}
    {action && <p role={action.error ? 'alert' : 'status'} className="c-meta">{action.error ? `${action.message} ${action.error} Check the task list before retrying.` : action.message}</p>}
    {chat && <Button variant="default" type="button" disabled={busy} onClick={() => setRound((value) => value + 1)}>Refresh tasks</Button>}
    {chat && !tasks && !error && !action?.pending && <p className="c-meta">Reading tasks…</p>}
    {tasks?.length === 0 && <p className="c-meta">No background tasks for this chat.</p>}
    {tasks?.map((task) => <section key={task.task_id} aria-label={task.script}>
      <p><code>{task.script}</code> · {phaseLabel(task.phase)}{task.phase === 'unknown' ? '' : ` · ${formatElapsed(task.elapsed_ms)}`}{task.status ? ` · ${task.status.stopped ? 'Stopped' : task.status.success ? 'Succeeded' : `Exit ${task.status.code ?? 'unknown'}`}` : ''}</p>
      {task.warning && <p role="status" className="c-meta">{task.warning}</p>}
      <Actions><Button variant="default" type="button" disabled={busy} onClick={() => void act({ action: 'output', task_id: task.task_id }, 'output', task.task_id)}>{output?.chat === chat && output.id === task.task_id ? 'Refresh output' : 'Show output'}</Button>
      {(task.phase === 'starting' || task.phase === 'running') && <Button variant="default" type="button" disabled={busy} onClick={() => setStopping({ chat, id: task.task_id })}>Stop</Button>}</Actions>
      {output?.chat === chat && output.id === task.task_id && <div>{output.value.text ? <pre className="c-diff-text">{output.value.text}</pre> : <p className="c-meta">No output reported yet.</p>}<p className="c-meta">{outputActive ? 'Output updates while the task runs.' : 'Output is a snapshot; use Refresh output to check again.'}</p>{output.updateFailed && <p role="status" className="c-meta">Could not update output; retrying.</p>}{output.value.truncated && <p className="c-meta">Showing the end of the output.</p>}</div>}
    </section>)}
    {stopping?.chat === chat && <div role="dialog" aria-modal="true" aria-label="Stop background task"><p>Stop this task and its child processes?</p>
      <Actions><Button variant="default" type="button" onClick={() => setStopping(null)}>Cancel</Button>
      <Danger disabled={busy || !tasks} onClick={() => void act({ action: 'stop', task_id: stopping.id }, 'stop')}>Stop task</Danger></Actions></div>}
    {chat && <Field label="New task" hint="Runs in this chat's project."><div className="c-sinline"><Text label="Command in this chat's project" value={command} disabled={busy} onChange={(value) => setDraft((previous) => ({ ...previous, [chat]: value }))} />
      <Button variant="default" type="button" disabled={busy || !tasks || !command.trim()} onClick={() => void act({ action: 'start', command }, 'start')}>Start background task</Button></div></Field>}
  </section>;
}

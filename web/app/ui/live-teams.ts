'use client';
// The live data source for the app: the engine snapshot and each task's session, polled, and the frame routes that post
// to the engine. Every route exists here because the engine has it; the frame disables a control only when its route
// is missing. After each post the state is read again, so what the screen shows is what the engine holds.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Command, Model, NativeConversation, Snapshot, SoloConversation, SoloTask, Team } from '../../lib/teams-api';
import type { TaskChanges } from './changes';
import type { Conversation } from './conversation';
import type { ChatRoutes, TeamData } from './frame';
import type { CalmTask, CalmWorkspace } from './sample';
import { conversationFromRun } from './conversation';
import type { Chat, Run } from '../../lib/runner';
import { changesFromSnapshot, conversationsFromSnapshot, sessionFor, sessionRefs, soloChanges, soloConversations, workspaceFromSnapshot, type SessionRef } from './teams-adapter';
import { newRequestId, type TeamsClient } from './teams-client';

const ALLOW_ALL = 'Allowed, and this lane edits without asking';
/** Task ids of chats with no folder: the engine's chat id behind this prefix, so they never collide with a run id. */
export const LOOSE = 'chat:';
/** Commands whose intent holds at any team revision: sent again with the current revision when the team moved. */
const RESENT_ON_MOVE = new Set<Command['kind']>(['stop_team', 'stop_provider', 'stop_lane', 'pause_team', 'pause_lane', 'handover_team']);

export type LiveTeams = {
  status: 'loading' | 'live' | 'error'; error: string | null;
  workspace: CalmWorkspace; conversations: Record<string, Conversation>; changes: Record<string, TaskChanges>; routes: Required<ChatRoutes>;
  /** Reads the engine again now. */
  retry: () => void;
  /** Models a lane may use, from Pi's provider settings; empty until read or when unreadable. */
  models: Model[];
  /** The team screens' data, or null before the first read. */
  team: TeamData | null;
};

export function useLiveTeams(project: string, client: TeamsClient, opts: { pollMs?: number } = {}): LiveTeams {
  const pollMs = opts.pollMs ?? 2000;
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [natives, setNatives] = useState<Record<string, NativeConversation>>({});
  const [sessionErrors, setSessionErrors] = useState<Record<string, string>>({});
  const [solos, setSolos] = useState<Record<string, SoloConversation>>({});
  // Chats with no folder (managed Pi chats): not in any project's snapshot, read from the engine state.
  const [loose, setLoose] = useState<{ chats: Chat[]; runs: Run[] }>({ chats: [], runs: [] });
  const [readError, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const error = actionError ?? readError;
  const state = useRef({ snapshot, natives, solos, loose });
  state.current = { snapshot, natives, solos, loose };
  const [models, setModels] = useState<Model[]>([]);
  useEffect(() => {
    let live = true;
    client.models?.().then((m) => {
      if (live) setModels([...m.gpt.map((id) => ({ provider: 'openai-codex', id })), ...m.claude.map((id) => ({ provider: 'claude-code-cli', id }))]);
    }).catch(() => { /* no models: the wizard refuses with its own reason */ });
    return () => { live = false; };
  }, [client]);
  // Team commands go one at a time; each carries the revision the previous receipt returned (or the snapshot's).
  const revisions = useRef<Record<string, number>>({});
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  // One request id per intent until the engine accepts it, so retrying the same message is not a second message.
  const intents = useRef(new Map<string, string>());
  const intent = async (key: string, run: (requestId: string) => Promise<unknown>) => {
    const id = intents.current.get(key) ?? newRequestId();
    intents.current.set(key, id);
    await run(id);
    intents.current.delete(key);
  };

  // Reads are numbered. The board is published as soon as its snapshot arrives, and only if no newer read was
  // published first; each session is read on its own, so a failing or slow session never holds back the board or
  // another session, and keeps what was last read. A poll tick starts nothing while a board read is still out, and a
  // session already being read is not read again (audit 4a4824d #7).
  const reads = useRef({ next: 0, published: 0, boardOut: false, sessionOut: new Set<string>(), sessionRead: {} as Record<string, number> });
  const refresh = useCallback(async (fromPoll = false) => {
    const r = reads.current;
    if (fromPoll && r.boardOut) return;
    const mine = ++r.next;
    r.boardOut = true;
    let snap: Snapshot;
    try {
      snap = await client.snapshot(project);
    } catch (err) {
      if (mine > r.published) setError(err instanceof Error ? err.message : String(err));
      return;
    } finally {
      if (mine === r.next) r.boardOut = false;
    }
    if (mine < r.published) return;
    r.published = mine;
    setSnapshot(snap);
    setError(null);
    // Each lane session and each solo run is read on its own, keyed so a failure or a slow read stays with it.
    const readOne = async <T,>(key: string, read: () => Promise<T>, keep: (value: T) => void) => {
      if (r.sessionOut.has(key)) return;
      r.sessionOut.add(key);
      try {
        const value = await read();
        if ((r.sessionRead[key] ?? 0) > mine) return;
        r.sessionRead[key] = mine;
        keep(value);
        setSessionErrors((all) => { if (!(key in all)) return all; const { [key]: _ok, ...rest } = all; return rest; });
      } catch (err) {
        // This read keeps what was last read and says it could not be read; the board and the other reads go on.
        if ((r.sessionRead[key] ?? 0) <= mine) setSessionErrors((all) => ({ ...all, [key]: err instanceof Error ? err.message : String(err) }));
      } finally {
        r.sessionOut.delete(key);
      }
    };
    await Promise.all([
      ...sessionRefs(snap).map((ref) => readOne(ref.sessionId, () => client.session(ref.projectId, ref.sessionId),
        (native) => setNatives((all) => ({ ...all, [ref.sessionId]: native })))),
      ...(client.soloConversation ? (snap.soloTasks ?? []).map((solo) => readOne(`solo:${solo.id}`, () => client.soloConversation!(project, solo.id),
        (read) => setSolos((all) => ({ ...all, [solo.id]: read })))) : []),
      ...(client.chats ? [readOne('loose-chats', () => client.chats!(), (read) => setLoose({
        chats: read.chats.filter((c) => !c.project_id && !c.archived), runs: read.runs.filter((r) => !r.project_id) }))] : []),
    ]);
  }, [client, project]);

  useEffect(() => {
    void refresh();
    if (!pollMs) return;
    const t = setInterval(() => void refresh(true), pollMs);
    return () => clearInterval(t);
  }, [refresh, pollMs]);

  const find = useCallback((taskId: string): { team: Team; ref: SessionRef | null } => {
    for (const team of state.current.snapshot?.teams ?? []) {
      const task = team.tasks.find((t) => t.id === taskId);
      if (task) return { team, ref: sessionFor(team, task) };
    }
    throw new Error(`Task ${taskId} is not in the snapshot.`);
  }, []);
  const session = (taskId: string) => {
    const { ref } = find(taskId);
    if (!ref) throw new Error('This task has no session yet.');
    return ref;
  };
  const sendOne = (teamId: string | null, cmd: Command) => {
    const run = queue.current.catch(() => {}).then(async () => {
      // Runtime events move the team revision while lanes work. A stop or pause expresses the same intent at any
      // revision, so on "Team changed" it re-reads the team and is sent again; other changes are not resent.
      for (let attempt = 0; ; attempt++) {
        const known = teamId ? state.current.snapshot?.teams.find((t) => t.id === teamId)?.revision ?? null : null;
        const revision = teamId ? Math.max(revisions.current[teamId] ?? -Infinity, known ?? -Infinity) : null;
        try {
          const receipt = await client.command(project, { requestId: newRequestId(), teamId, revision: revision === -Infinity ? null : revision, command: cmd });
          if (receipt?.teamId) revisions.current[receipt.teamId] = receipt.revision;
          return;
        } catch (err) {
          const moved = err instanceof Error && /^Team changed/.test(err.message);
          if (!moved || !teamId || !RESENT_ON_MOVE.has(cmd.kind) || attempt >= 4) throw err;
          const fresh = await client.snapshot(project);
          state.current.snapshot = fresh;
          const latest = fresh.teams.find((t) => t.id === teamId)?.revision;
          if (latest != null) revisions.current[teamId] = latest;
        }
      }
    });
    queue.current = run;
    return run;
  };
  const command = (team: Team, cmd: Command) => sendOne(team.id, cmd);
  // A failed post shows its error and rethrows, so the frame keeps the card unanswered. The error stays until the next
  // action, so a later successful read does not wipe it from the status line.
  const post = <T,>(fn: () => Promise<T>) => { setActionError(null); return fn().then((v) => Promise.resolve(refresh()).then(() => v), (err: unknown) => {
    setActionError(err instanceof Error ? err.message : String(err));
    throw err;
  }); };

  // One answer path for an edit prompt, from the chat card or the board card: its own epoch, approved unless rejected,
  // and Allow all edits also sets the lane to allow edits.
  const answerEdit = async (cardId: string, answer: string) => {
    const edit = state.current.snapshot?.pendingEdits?.find((p) => p.id === cardId || cardId.startsWith(`${p.id}:`));
    if (!edit) throw new Error('This edit is no longer pending.');
    await client.answerEdit(edit.projectId, edit.sessionId, edit.id, { epoch: edit.epoch, approved: answer !== 'Rejected' });
    const team = state.current.snapshot?.teams.find((t) => t.id === edit.teamId);
    if (answer !== ALLOW_ALL || !edit.laneId || !team) return;
    // Two writes: the edit is already allowed when the lane change is sent, so a failure says both outcomes.
    try {
      await command(team, { kind: 'edit_lane', laneId: edit.laneId, changes: { mode: 'allow_edits' } });
    } catch (err) {
      const lane = team.lanes.find((l) => l.id === edit.laneId)?.name ?? 'the lane';
      throw new Error(`The edit was allowed, but ${lane} still asks before edits: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // A solo task talks to its own run's chat and stops by cancelling its own run (audit 4a4824d #6).
  const soloOf = (taskId: string): SoloTask | undefined => state.current.snapshot?.soloTasks?.find((s) => s.id === taskId);
  const sendSolo = async (solo: SoloTask, text: string) => {
    const model = state.current.solos[solo.id]?.model;
    if (!client.sendChat) throw new Error('This engine cannot send to a solo task.');
    if (!model) throw new Error('This task has not been read yet. Try again in a moment.');
    await intent(`solo|${solo.id}|${text}`, (request_id) => client.sendChat!(solo.chatId,
      { text, chat_model: model, run_model: model, mode: 'Build', auto: true, manual: false, request_id }));
  };

  const looseOf = (taskId: string): Chat | undefined =>
    taskId.startsWith(LOOSE) ? state.current.loose.chats.find((c) => c.id === taskId.slice(LOOSE.length)) : undefined;
  const sendLoose = async (chat: Chat, text: string) => {
    if (!client.sendChat) throw new Error('This engine cannot send to a chat.');
    await intent(`chat|${chat.id}|${text}`, (request_id) => client.sendChat!(chat.id,
      { text, chat_model: chat.model, run_model: chat.model, auto: false, manual: false, request_id }));
  };

  const routes: Required<ChatRoutes> = {
    onStartChat: (title, model) => post(async () => {
      if (!client.startChat) throw new Error('This engine cannot start a chat without a folder.');
      return LOOSE + (await client.startChat(title, model)).chatId;
    }),
    onSend: (taskId, text) => post(async () => {
      const chat = looseOf(taskId);
      if (chat) return sendLoose(chat, text);
      const solo = soloOf(taskId);
      if (solo) return sendSolo(solo, text);
      const r = session(taskId);
      const working = ['working', 'starting'].includes(state.current.natives[r.sessionId]?.state ?? '');
      await intent(`send|${taskId}|${text}`, (request_id) => client.input(r.projectId, r.sessionId, { action: working ? 'steer' : 'send', request_id, text }));
    }),
    onQueue: (taskId, text) => post(async () => {
      const chat = looseOf(taskId);
      if (chat) return sendLoose(chat, text);
      const solo = soloOf(taskId);
      if (solo) return sendSolo(solo, text);
      const r = session(taskId);
      await intent(`queue|${taskId}|${text}`, (request_id) => client.input(r.projectId, r.sessionId, { action: 'follow_up', request_id, text }));
    }),
    onStop: (taskId) => post(async () => {
      const solo = soloOf(taskId);
      if (solo) {
        if (!client.cancelRun) throw new Error('This engine cannot stop a solo task.');
        await client.cancelRun(solo.id);
        return;
      }
      const r = session(taskId);
      const epoch = state.current.natives[r.sessionId]?.owner?.epoch;
      if (!epoch) throw new Error('No running writer to stop.');
      await client.stop(r.projectId, r.sessionId, epoch);
    }),
    onReview: (taskId, accepted, entryId) => post(() => command(find(taskId).team,
      { kind: 'review_task', taskId, accepted, ...(entryId ? { entryId } : {}) })),
    onTeamCommand: (teamId, cmd) => post(() => sendOne(teamId, cmd)),
    onStartTask: (title, model) => post(async () => {
      if (!client.startRun) throw new Error('This engine cannot start a solo task.');
      return (await client.startRun(project, title, model)).runId;
    }),
    onAnswer: (taskId, cardId, answer) => post(async () => {
      const { team } = find(taskId);
      const item = team.inbox.find((i) => i.id === cardId);
      if (item) {
        const choice = item.choices.find((c) => c.label === answer);
        if (!choice) throw new Error(`"${answer}" is not a choice on this item.`);
        return command(team, { kind: 'answer', itemId: item.id, choiceId: choice.id });
      }
      await answerEdit(cardId, answer);
    }),
    onAnswerEdit: (editId, answer) => post(() => answerEdit(editId, answer)),
  };

  const views = useMemo(() => {
    const looseTasks: CalmTask[] = loose.chats.map((c) => ({ id: LOOSE + c.id, title: c.title, state: c.busy ? 'running' : 'done',
      note: c.busy ? 'Chat · no folder · working' : 'Chat · no folder', project: '', lane: null, branch: null }));
    const looseChats = Object.fromEntries(loose.chats.map((c) => [LOOSE + c.id, conversationFromRun(c, loose.runs)]));
    if (!snapshot) return { workspace: { sample: false, project, tasks: looseTasks, spendToday: '' }, conversations: looseChats, changes: {} };
    const workspace = workspaceFromSnapshot(snapshot, { project, sample: false });
    return {
      workspace: { ...workspace, tasks: [...workspace.tasks, ...looseTasks] },
      conversations: { ...withReadErrors(snapshot, conversationsFromSnapshot(snapshot, natives), sessionErrors),
        ...withSoloReadErrors(snapshot, soloConversations(snapshot, solos), sessionErrors), ...looseChats },
      changes: { ...changesFromSnapshot(snapshot, natives), ...soloChanges(snapshot, solos) },
    };
  }, [snapshot, natives, solos, sessionErrors, project, loose]);

  return { status: error && !snapshot ? 'error' : snapshot ? 'live' : 'loading', error, ...views, routes, retry: () => void refresh(), models,
    team: snapshot ? { teams: snapshot.teams, templates: snapshot.templates, models, pendingEdits: snapshot.pendingEdits ?? [] } : null };
}

/** Marks each task whose session read failed, keeping the entries of the last read that worked. */
function withReadErrors(snapshot: Snapshot, conversations: Record<string, Conversation>, errors: Record<string, string>): Record<string, Conversation> {
  if (!Object.keys(errors).length) return conversations;
  const out = { ...conversations };
  for (const team of snapshot.teams) for (const task of team.tasks) {
    const ref = sessionFor(team, task);
    const readError = ref ? errors[ref.sessionId] : undefined;
    if (readError) out[task.id] = { ...(out[task.id] ?? { running: false, contextPercent: null, entries: [] }), readError };
  }
  return out;
}

/** Marks each solo task whose run could not be read, keeping the entries of the last read that worked. */
function withSoloReadErrors(snapshot: Snapshot, conversations: Record<string, Conversation>, errors: Record<string, string>): Record<string, Conversation> {
  const out = { ...conversations };
  for (const solo of snapshot.soloTasks ?? []) {
    const readError = errors[`solo:${solo.id}`];
    if (readError) out[solo.id] = { ...(out[solo.id] ?? { running: false, contextPercent: null, entries: [] }), readError };
  }
  return out;
}

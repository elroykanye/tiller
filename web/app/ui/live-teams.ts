'use client';
// The live data source for the app: the engine snapshot and each task's session, polled, and the frame routes that post
// to the engine. Every route exists here because the engine has it; the frame disables a control only when its route
// is missing. After each post the state is read again, so what the screen shows is what the engine holds.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MODELS_CHANGED, modelsOf, modelsProblemOf, namesOf, providerOfFamily, startArgs, type RunPick } from './run-model';
import type { Command, Model, NativeConversation, Snapshot, SoloConversation, SoloTask, Team } from '../../lib/teams-api';
import type { TaskChanges } from './changes';
import type { Conversation, Policy } from './conversation';
import type { ChatRoutes, TeamData } from './frame';
import type { CalmTask, CalmWorkspace } from './sample';
import { conversationFromRun } from './conversation';
import type { Chat, Run } from '../../lib/runner';
import { changesFromSnapshot, conversationsFromSnapshot, sessionFor, sessionRefs, soloChanges, soloConversations, workspaceFromSnapshot, type SessionRef } from './teams-adapter';
import { newRequestId, TeamsHttpError, type TeamsClient } from './teams-client';
import { CHAT_MODES, type ChatMode } from './chats-home';

const ALLOW_ALL = 'Allowed, and this lane edits without asking';
/** Task ids of chats with no folder: the engine's chat id behind this prefix, so they never collide with a run id. */
export const LOOSE = 'chat:';
/** Commands whose intent holds at any team revision: sent again with the current revision when the team moved. */
const RESENT_ON_MOVE = new Set<Command['kind']>(['retry_task', 'stop_team', 'stop_provider', 'stop_lane', 'pause_team', 'pause_lane', 'handover_team']);

// A plan approval can be retried only while the plan and the context shown to
// the operator still match. Runtime usage and status updates may move the team revision.
function planApprovalContext(team: Team | undefined, revision: number): string | null {
  if (!team?.plan || team.plan.approved || team.plan.revision !== revision || !['awaiting_approval', 'active'].includes(team.state)) return null;
  return JSON.stringify({ state: team.state, plan: team.plan, source: team.source, rules: team.rules, limits: team.limits,
    managerModel: team.managerModel, jobs: team.jobs, lanes: team.lanes.map(({ id, name, scope, mode, environment, model, dailyTokens, deadline }) =>
      ({ id, name, scope, mode, environment, model, dailyTokens, deadline })) });
}

function stoppedPlanContext(team: Team | undefined): string | null {
  if (!team || team.state !== 'planning' || !team.planningStopped || team.plan) return null;
  return JSON.stringify({ source: team.source, rules: team.rules, limits: team.limits, managerModel: team.managerModel,
    jobs: team.jobs, lanes: team.lanes.map(({ id, name, scope, mode, environment, model, dailyTokens, deadline }) =>
      ({ id, name, scope, mode, environment, model, dailyTokens, deadline })) });
}

function configurationContext(team: Team | undefined, changes: Record<string, unknown>): string | null {
  if (!team) return null;
  const current = team as unknown as Record<string, unknown>;
  return JSON.stringify(Object.keys(changes).sort().map((key) => [key, current[key]]));
}
function laneConfigurationContext(team: Team | undefined, laneId: string, changes: Record<string, unknown>): string | null {
  const lane = team?.lanes.find((item) => item.id === laneId);
  if (!lane) return null;
  const current = lane as unknown as Record<string, unknown>;
  return JSON.stringify(Object.keys(changes).sort().map((key) => [key, current[key] ?? null]));
}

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

/** The chat started, but not in the mode asked: say so with the engine's mode, never show the asked one as applied. */
function appliedAsAsked(asked: ChatMode | undefined, applied: ChatMode | null | undefined) {
  if (!asked || applied === asked) return;
  const word = (m: ChatMode | null | undefined) => CHAT_MODES.find((c) => c.value === m)?.label ?? 'its default mode';
  throw new Error(`The engine started the chat in ${word(applied)}, not ${word(asked)}.`);
}

export function useLiveTeams(project: string, client: TeamsClient, opts: { pollMs?: number; modelRetryMs?: number } = {}): LiveTeams {
  const pollMs = opts.pollMs ?? 2000;
  const modelRetryMs = opts.modelRetryMs ?? 3000;
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [natives, setNatives] = useState<Record<string, NativeConversation>>({});
  const [sessionErrors, setSessionErrors] = useState<Record<string, string>>({});
  const [solos, setSolos] = useState<Record<string, SoloConversation>>({});
  // Chats with no folder (managed Pi chats): not in any project's snapshot, read from the engine state.
  // Chats outside any folder, and every chat's own mode as the engine reports it (solo chats included).
  // models: every chat's own model as the engine reports it, solo chats included. A message carries it, because a message
  // that names another provider moves the chat back to that provider's default (lib.rs send_chat).
  const [loose, setLoose] = useState<{ chats: Chat[]; runs: Run[]; modes: Record<string, ChatMode | undefined>; models?: Record<string, { model: string; id: string | null }> }>({ chats: [], runs: [], modes: {} });
  const [readError, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const error = actionError ?? readError;
  const observedStopTurns = useRef<Record<string, string>>({});
  const sentSoloRequests = useRef<Record<string, { id: string; dispatched: boolean; cancelled: boolean }>>({});
  const preparingSoloRequests = useRef<Record<string, { cancelled: boolean }>>({});
  const liveReadSequence = useRef<Record<string, number>>({});
  const observedRunStops = useRef<Record<string, { runId: string; generation: string; turnId: string }>>({});
  const retryInFlight = useRef(new Map<string, Promise<void>>());
  const acceptedRetries = useRef(new Map<string, Set<string>>());
  const state = useRef({ snapshot, natives, solos, loose });
  state.current = { snapshot, natives, solos, loose };
  const [models, setModels] = useState<Model[]>([]);
  // Why Pi's list is empty, as the engine said it; shown where the model is chosen, never replaced by a fixed list.
  const [modelsProblem, setModelsProblem] = useState<string | null>(null);
  // The model Pi is set to on each subscription, which a chat moved to "Pi default" is given by its exact id.
  const defaults = useRef<{ gpt: string | null; claude: string | null }>({ gpt: null, claude: null });
  // Pi's display name per "provider/id", kept apart from the models so a team command carries only provider and id.
  const [modelNames, setModelNames] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    if (!client.models) { setModelsProblem('This engine does not list Pi\'s models.'); return; }
    const list = client.models;
    // A failed read (Pi slow to start, a timeout) is asked again with a growing wait, never left until a restart:
    // the preview at 3245ba7 kept "No models" on the composer while Settings listed them.
    // Only the newest read counts: one begun before a key changed must not put its older list back.
    let newest = 0;
    const read = (wait: number) => {
      const mine = ++newest;
      list().then((m) => {
        if (!live || mine !== newest) return;
        defaults.current = { gpt: m.default_gpt || null, claude: m.default_claude || null };
        setModels(modelsOf(m));
        setModelsProblem(modelsProblemOf(m));
        void namesOf(m, client).then((names) => { if (live && mine === newest) setModelNames(names); });
      }).catch((err) => {
        if (!live || mine !== newest) return;
        setModelsProblem(err instanceof Error ? err.message : String(err));
        retry = setTimeout(() => read(Math.min(wait * 2, 30_000)), wait);
      });
    };
    read(modelRetryMs);
    const again = () => { if (retry) clearTimeout(retry); read(modelRetryMs); };
    window.addEventListener(MODELS_CHANGED, again);
    return () => { live = false; if (retry) clearTimeout(retry); window.removeEventListener(MODELS_CHANGED, again); };
  }, [client, modelRetryMs]);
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
  // A chat's model as the engine saved it on a change. Until a read that began after the change arrives, it wins over
  // what reads say: an older read could still bring the old model back, and the next message would then send it and
  // undo the change (Reviewer, 18 Dec). `after` is the read number current when the change was saved.
  const chosen = useRef<Record<string, { model: string; id: string; after: number }>>({});
  const modelOf = (chatId: string) => chosen.current[chatId] ?? state.current.loose.models?.[chatId];
  // One model change per chat at a time: the next waits for the last answer, so the engine keeps the latest pick (Reviewer, 18 Dec).
  const changing = useRef<Record<string, Promise<unknown>>>({});
  // A send or retry waits for a model change still saving, then uses that model: sent at once it would run on the old
  // provider, and the engine would move the chat back (Reviewer, 18 Dec).
  const settled = (chatId: string) => (changing.current[chatId] ?? Promise.resolve()).catch(() => {});
  const refresh = useCallback(async (fromPoll = false) => {
    const r = reads.current;
    if (fromPoll && r.boardOut) return;
    const mine = ++r.next;
    r.boardOut = true;
    let snap: Snapshot;
    let folderlessState: Awaited<ReturnType<NonNullable<TeamsClient['chats']>>> | undefined;
    try {
      if (project) {
        snap = await client.snapshot(project);
      } else {
        if (!client.chats) throw new Error('This engine cannot read chats without a project.');
        folderlessState = await client.chats();
        snap = { cursor: 0, teams: [], templates: [], soloTasks: [] };
      }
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
      // PA's own chat is left out: PA has one way in, its side panel (Manager, 7 Dec). The engine names it by id in the saved
      // PA configuration; a chat merely titled "PA" stays.
      ...(client.chats ? [readOne('loose-chats', async () => ({ ...(folderlessState ?? await client.chats!()), pa: client.paChatId ? await client.paChatId().catch(() => null) : null }), (read) => setLoose({
        chats: read.chats.filter((c) => !c.project_id && !c.archived && c.id !== read.pa), runs: read.runs.filter((r) => !r.project_id),
        modes: Object.fromEntries(read.chats.map((c) => [c.id, c.mode])),
        models: Object.fromEntries(read.chats.map((c) => {
          const saved = chosen.current[c.id];
          if (saved && mine > saved.after) delete chosen.current[c.id];
          return [c.id, saved && mine <= saved.after ? { model: saved.model, id: saved.id } : { model: c.model, id: c.model_id ?? null }];
        })) }))] : []),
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
    const shown = teamId ? state.current.snapshot?.teams.find((t) => t.id === teamId) : undefined;
    const reviewed = cmd.kind === 'approve_plan' ? planApprovalContext(shown, cmd.planRevision)
      : cmd.kind === 'retry_plan' ? stoppedPlanContext(shown)
      : cmd.kind === 'configure' && cmd.expected ? configurationContext(shown, cmd.changes)
      : cmd.kind === 'edit_lane' && cmd.expected ? laneConfigurationContext(shown, cmd.laneId, cmd.changes) : null;
    const run = queue.current.catch(() => {}).then(async () => {
      // Runtime events move the team revision while lanes work. A stop or pause expresses the same intent at any
      // revision, so on "Team changed" it re-reads the team and is sent again; other changes are not resent.
      for (let attempt = 0; ; attempt++) {
        const known = teamId ? state.current.snapshot?.teams.find((t) => t.id === teamId)?.revision ?? null : null;
        const revision = teamId ? Math.max(revisions.current[teamId] ?? -Infinity, known ?? -Infinity) : null;
        try {
          const receipt = await client.command(project, { requestId: newRequestId(), teamId, revision: revision === -Infinity ? null : revision, command: cmd });
          if (receipt?.teamId) revisions.current[receipt.teamId] = receipt.revision;
          return receipt?.teamId;
        } catch (err) {
          const moved = err instanceof Error && /^Team changed/.test(err.message);
          if (!moved || !teamId || (!RESENT_ON_MOVE.has(cmd.kind) && !reviewed) || attempt >= 4) throw err;
          const fresh = await client.snapshot(project);
          if (cmd.kind === 'approve_plan' && planApprovalContext(fresh.teams.find((t) => t.id === teamId), cmd.planRevision) !== reviewed) throw err;
          if (cmd.kind === 'retry_plan' && stoppedPlanContext(fresh.teams.find((t) => t.id === teamId)) !== reviewed) throw err;
          if (cmd.kind === 'configure' && configurationContext(fresh.teams.find((t) => t.id === teamId), cmd.changes) !== reviewed) throw err;
          if (cmd.kind === 'edit_lane' && laneConfigurationContext(fresh.teams.find((t) => t.id === teamId), cmd.laneId, cmd.changes) !== reviewed) throw err;
          state.current.snapshot = fresh;
          const latest = fresh.teams.find((t) => t.id === teamId)?.revision;
          if (latest != null) revisions.current[teamId] = latest;
        }
      }
    });
    queue.current = run;
    return run;
  };
  const command = async (team: Team, cmd: Command): Promise<void> => { await sendOne(team.id, cmd); };
  // A failed post shows its error and rethrows, so the frame keeps the card unanswered. The error stays until the next
  // action, so a later successful read does not wipe it from the status line.
  const post = <T,>(fn: () => Promise<T>) => { setActionError(null); return fn().then((v) => Promise.resolve(refresh()).then(() => v), async (err: unknown) => {
    if (err instanceof Error && /^(Team changed|Team settings changed elsewhere)/.test(err.message)) await refresh();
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
    if (answer !== ALLOW_ALL || !edit.laneId || !team || (edit.tool && !['edit', 'write'].includes(edit.tool))) return;
    // Two writes: the edit is already allowed when the lane change is sent, so a failure says both outcomes.
    try {
      await command(team, { kind: 'edit_lane', laneId: edit.laneId, changes: { mode: 'allow_edits' } });
    } catch (err) {
      const lane = team.lanes.find((l) => l.id === edit.laneId)?.name ?? 'the lane';
      throw new Error(`The edit was allowed, but ${lane} still asks before edits: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // A solo task talks to its run’s chat. Later turns have their own writer after the original run ends.
  const soloOf = (taskId: string): SoloTask | undefined => state.current.snapshot?.soloTasks?.find((s) => s.id === taskId);
  const newSoloRequest = (taskId: string, id: string) => {
    const request = { id, dispatched: false, cancelled: false };
    sentSoloRequests.current[taskId] = request;
    return request;
  };
  const releaseSettledSoloRequest = async (taskId: string, chatId: string) => {
    const previous = sentSoloRequests.current[taskId];
    if (!previous) return;
    if (!previous.dispatched || !client.liveReply) throw new Error('The previous request is still being resolved. Check its outcome before retrying.');
    if (preparingSoloRequests.current[taskId]) throw new Error('Another request is still being prepared.');
    const preparing = { cancelled: false };
    preparingSoloRequests.current[taskId] = preparing;
    try {
      const reply = await client.liveReply(chatId);
      if (preparing.cancelled) throw new Error('Stopped before sending.');
      if (sentSoloRequests.current[taskId] !== previous || !reply?.settledStopRequests?.includes(previous.id))
        throw new Error('The previous request is still being resolved. Check its outcome before retrying.');
      delete sentSoloRequests.current[taskId];
    } finally {
      if (preparingSoloRequests.current[taskId] === preparing) delete preparingSoloRequests.current[taskId];
    }
  };
  const dispatchSoloRequest = async <T,>(taskId: string, request: ReturnType<typeof newSoloRequest>, send: () => Promise<T>) => {
    if (request.cancelled) {
      if (sentSoloRequests.current[taskId] === request) delete sentSoloRequests.current[taskId];
      throw new Error('Stopped before sending.');
    }
    request.dispatched = true;
    try {
      const result = await send();
      // An initial retry may acknowledge an earlier claim without accepting
      // this invocation's new Stop nonce.
      if (result && typeof result === 'object' && 'alreadyRequested' in result && result.alreadyRequested === true) {
        if (sentSoloRequests.current[taskId] === request) delete sentSoloRequests.current[taskId];
        return result;
      }
      return result;
    } catch (error) {
      if (error instanceof TeamsHttpError && error.status === 409 && sentSoloRequests.current[taskId] === request)
        delete sentSoloRequests.current[taskId];
      throw error;
    }
  };
  const sendSolo = async (solo: SoloTask, text: string) => {
    if (!client.sendChat) throw new Error('This engine cannot send to a solo task.');
    delete observedStopTurns.current[solo.id];
    await intent(`solo|${solo.id}|${text}`, async (request_id) => {
      if (sentSoloRequests.current[solo.id] && sentSoloRequests.current[solo.id].id !== request_id) await releaseSettledSoloRequest(solo.id, solo.chatId);
      const request = newSoloRequest(solo.id, request_id);
      await settled(solo.chatId);
      const model = modelOf(solo.chatId)?.model ?? state.current.solos[solo.id]?.model;
      if (!model) {
        if (sentSoloRequests.current[solo.id] === request) delete sentSoloRequests.current[solo.id];
        throw new Error('This task has not been read yet. Try again in a moment.');
      }
      return dispatchSoloRequest(solo.id, request, () => client.sendChat!(solo.chatId,
        { text, chat_model: model, run_model: model, mode: 'Build', auto: true, manual: false, request_id, recovery_run_id: solo.id }));
    });
  };

  const looseOf = (taskId: string): Chat | undefined =>
    taskId.startsWith(LOOSE) ? state.current.loose.chats.find((c) => c.id === taskId.slice(LOOSE.length)) : undefined;
  const sendLoose = async (chat: Chat, text: string) => {
    if (!client.sendChat) throw new Error('This engine cannot send to a chat.');
    await settled(chat.id);
    await intent(`chat|${chat.id}|${text}`, (request_id) => client.sendChat!(chat.id,
      { text, chat_model: modelOf(chat.id)?.model ?? chat.model, run_model: modelOf(chat.id)?.model ?? chat.model, auto: false, manual: false, request_id }));
  };
  const stopChatWriter = async (projectId: string, sessionId: string) => {
    const current = await client.session(projectId, sessionId);
    const epoch = current.owner?.epoch;
    if (current.session !== sessionId || !epoch || (current.state !== 'working' && current.state !== 'starting')) {
      throw new Error('There is no ongoing reply to stop.');
    }
    await client.stop(projectId, sessionId, epoch);
  };

  const routes: Required<ChatRoutes> = {
    chatModes: true,
    onStartChat: (title, model, mode, modelId) => post(async () => {
      if (!client.startChat) throw new Error('This engine cannot start a chat without a folder.');
      const started = await (modelId ? client.startChat(title, model, mode, modelId) : client.startChat(title, model, mode));
      appliedAsAsked(mode, started.permission);
      return LOOSE + started.chatId;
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
      const loose = looseOf(taskId);
      if (loose) return stopChatWriter('no-project', loose.id);
      const solo = soloOf(taskId);
      if (solo) {
        const preparing = preparingSoloRequests.current[taskId];
        if (preparing) { preparing.cancelled = true; return; }
        const request = sentSoloRequests.current[taskId];
        if (request && !request.dispatched) { request.cancelled = true; return; }
        if (request && client.stopChatRequest) {
          await client.stopChatRequest(solo.chatId, request.id);
          return;
        }
        const turn = observedStopTurns.current[taskId];
        if (turn && client.stopChatTurn) {
          await client.stopChatTurn(solo.chatId, turn);
          return;
        }
        const run = observedRunStops.current[taskId];
        if (run && run.runId === solo.id && client.stopRunTurn) {
          await client.stopRunTurn(run.runId, run.generation, run.turnId);
          return;
        }
        if (solo.initialGeneration && !state.current.solos[solo.id]?.chatBusy && ['Queued', 'Running', 'Checking', 'Delivering'].includes(solo.status) && client.stopInitialRun) {
          await client.stopInitialRun(solo.id, solo.initialGeneration);
          return;
        }
        // Starting, run-owned and unknown turns remain fail-closed until they have a safe cancellation boundary.
        if (!client.cancelRun) throw new Error('This engine cannot stop a solo task.');
        await client.cancelRun(solo.id, true);
        return;
      }
      const r = session(taskId);
      const epoch = state.current.natives[r.sessionId]?.owner?.epoch;
      if (!epoch) throw new Error('No running writer to stop.');
      await client.stop(r.projectId, r.sessionId, epoch);
    }),
    onStopSending: (taskId) => post(async () => {
      const solo = soloOf(taskId);
      const preparing = preparingSoloRequests.current[taskId];
      if (solo && preparing) { preparing.cancelled = true; return; }
      const request = sentSoloRequests.current[taskId];
      if (!solo || !request) throw new Error('This send cannot be stopped yet.');
      if (!request.dispatched) { request.cancelled = true; return; }
      if (!client.stopChatRequest) throw new Error('This send cannot be stopped yet.');
      await client.stopChatRequest(solo.chatId, request.id);
    }),
    live: async (taskId) => {
      const chat = looseOf(taskId)?.id ?? soloOf(taskId)?.chatId;
      const sequence = (liveReadSequence.current[taskId] ?? 0) + 1;
      liveReadSequence.current[taskId] = sequence;
      const request = sentSoloRequests.current[taskId];
      const dispatchedAtStart = request?.dispatched === true;
      const reply = chat && client.liveReply ? await client.liveReply(chat) : null;
      if (liveReadSequence.current[taskId] !== sequence || sentSoloRequests.current[taskId] !== request) return reply;
      // A read started before dispatch may still describe the previous writer.
      // Matching server evidence can also resolve a lost response.
      if (request && dispatchedAtStart && ((reply?.stopTurnId && reply.stopRequestId === request.id) || reply?.settledStopRequests?.includes(request.id))) delete sentSoloRequests.current[taskId];
      if (reply?.stopTurnId) observedStopTurns.current[taskId] = reply.stopTurnId;
      else delete observedStopTurns.current[taskId];
      if (reply?.stopRun) observedRunStops.current[taskId] = reply.stopRun;
      else delete observedRunStops.current[taskId];
      return reply;
    },
    onContinueUnknown: (taskId, recovery) => post(async () => {
      const solo = soloOf(taskId);
      const loose = looseOf(taskId);
      const chatId = solo?.chatId ?? loose?.id;
      if (!chatId || chatId !== recovery.chatId || !client.replyAction) throw new Error('This recovery choice changed. Refresh and try again.');
      await client.replyAction(chatId, recovery.imported ? { action: 'acknowledge_imported_interruption', expected_id: recovery.dispatchId } : { action: 'continue_without_replay', expected_dispatch_id: recovery.dispatchId });
    }),
    onRetry: (taskId, shownIdentity) => {
      if (shownIdentity && acceptedRetries.current.get(taskId)?.has(shownIdentity)) return Promise.resolve();
      const existing = retryInFlight.current.get(taskId);
      if (existing) return existing;
      const solo = soloOf(taskId);
      const read = solo ? state.current.solos[solo.id] : undefined;
      const currentIdentity = read?.replyRetryEligible ? read.replyRetryIdentity
        : read?.initialRetryEligible ? read.initialRetryIdentity : null;
      const attempt = post(async () => {
      const loose = looseOf(taskId);
      if (solo) {
        if (shownIdentity && shownIdentity !== currentIdentity)
          throw new Error('The retry target changed. Refresh before trying again.');
        const identity = shownIdentity ?? currentIdentity ?? undefined;
        if (sentSoloRequests.current[taskId]) await releaseSettledSoloRequest(taskId, solo.chatId);
        delete observedStopTurns.current[taskId];
        if (state.current.solos[solo.id]?.replyRetryEligible) {
          const stopNonce = identity ? newRequestId() : undefined;
          const request = stopNonce ? newSoloRequest(taskId, `retry:${identity}:${stopNonce}`) : undefined;
          await settled(solo.chatId);
          const model = modelOf(solo.chatId)?.model ?? state.current.solos[solo.id]?.model;
          if (!model || !client.replyAction) {
            if (request && sentSoloRequests.current[taskId] === request) delete sentSoloRequests.current[taskId];
            throw new Error('This chat cannot retry the saved reply yet.');
          }
          const action = () => client.replyAction!(solo.chatId, { action: 'retry', model, ...(identity ? { expected_retry_identity: identity, stop_nonce: stopNonce } : {}) });
          if (request) await dispatchSoloRequest(taskId, request, action); else await action();
        } else {
          if (!state.current.solos[solo.id]?.initialRetryEligible || !client.retryInitialRun)
            throw new Error('This task does not have a confirmed outcome that can be retried.');
          const stopNonce = identity ? newRequestId() : undefined;
          const request = stopNonce ? newSoloRequest(taskId, `retry:${identity}:${stopNonce}`) : undefined;
          if (identity && request) await dispatchSoloRequest(taskId, request, () => client.retryInitialRun!(project, solo.id, identity, stopNonce));
          else await client.retryInitialRun(project, solo.id);
        }
        if (identity) {
          const accepted = acceptedRetries.current.get(taskId) ?? new Set<string>();
          accepted.add(identity);
          if (accepted.size > 32) accepted.delete(accepted.values().next().value!);
          acceptedRetries.current.set(taskId, accepted);
        }
        return;
      }
      const chat = loose?.id;
      if (chat) await settled(chat);
      const model = (chat ? modelOf(chat)?.model : undefined) ?? loose?.model;
      if (!chat || !client.replyAction) throw new Error('This engine cannot retry this task’s reply.');
      if (!model) throw new Error('This chat has not been read yet. Try again in a moment.');
      // The engine retries only a reply that is not running (lib.rs:2248-2255): stop the stalled one first. A stop
      // refused because the reply already ended is fine; the retry then says whether there is anything to retry.
      await client.replyAction(chat, { action: 'stop' }).catch(() => {});
      await client.replyAction(chat, { action: 'retry', model });
      });
      retryInFlight.current.set(taskId, attempt);
      const release = () => { if (retryInFlight.current.get(taskId) === attempt) retryInFlight.current.delete(taskId); };
      void attempt.then(release, release);
      return attempt;
    },
    onRetryWithModel: (taskId, identity, choice) => {
      if (acceptedRetries.current.get(taskId)?.has(identity)) return Promise.reject(new Error('This retry has already started.'));
      const existing = retryInFlight.current.get(taskId);
      if (existing) return Promise.reject(new Error('Another retry is already starting.'));
      const attempt = post(async () => {
        const solo = soloOf(taskId);
        const read = solo && state.current.solos[solo.id];
        const currentIdentity = read?.replyRetryEligible ? read.replyRetryIdentity : read?.initialRetryEligible ? read.initialRetryIdentity : null;
        if (!solo || !read || currentIdentity !== identity)
          throw new Error('The retry target changed. Refresh before trying again.');
        if (!models.some((model) => model.provider === choice.provider && model.id === choice.id)
          || !['openai-codex', 'claude-code-cli'].includes(choice.provider))
          throw new Error('That model is no longer available.');
        if (sentSoloRequests.current[taskId]) await releaseSettledSoloRequest(taskId, solo.chatId);
        const stopNonce = newRequestId();
        const request = newSoloRequest(taskId, `retry:${identity}:${stopNonce}`);
        await settled(solo.chatId);
        const escalation = { provider: choice.provider, model_id: choice.id, approved: true as const };
        if (read.replyRetryEligible) {
          const model = modelOf(solo.chatId)?.model ?? read.model;
          if (!model || !client.replyAction) {
            if (sentSoloRequests.current[taskId] === request) delete sentSoloRequests.current[taskId];
            throw new Error('This chat cannot retry the saved reply yet.');
          }
          await dispatchSoloRequest(taskId, request, () => client.replyAction!(solo.chatId, { action: 'retry', model, expected_retry_identity: identity, stop_nonce: stopNonce, escalation }));
        } else {
          if (!read.initialRetryEligible || !client.retryInitialRun) {
            if (sentSoloRequests.current[taskId] === request) delete sentSoloRequests.current[taskId];
            throw new Error('This task cannot retry the saved request yet.');
          }
          await dispatchSoloRequest(taskId, request, () => client.retryInitialRun!(project, solo.id, identity, stopNonce, escalation));
        }
        const accepted = acceptedRetries.current.get(taskId) ?? new Set<string>();
        accepted.add(identity);
        if (accepted.size > 32) accepted.delete(accepted.values().next().value!);
        acceptedRetries.current.set(taskId, accepted);
      });
      retryInFlight.current.set(taskId, attempt);
      const release = () => { if (retryInFlight.current.get(taskId) === attempt) retryInFlight.current.delete(taskId); };
      void attempt.then(release, release);
      return attempt;
    },
    onReview: (taskId, accepted, entryId) => post(() => command(find(taskId).team,
      { kind: 'review_task', taskId, accepted, ...(entryId ? { entryId } : {}) })),
    onTeamCommand: (teamId, cmd) => post(() => sendOne(teamId, cmd)),
    onStartTask: (title, model, mode, modelId) => post(async () => {
      if (!client.startRun) throw new Error('This engine cannot start a solo task.');
      const started = await (modelId ? client.startRun(project, title, model, mode, modelId) : client.startRun(project, title, model, mode));
      appliedAsAsked(mode, started.permission);
      return started.runId;
    }),
    onAnswer: (taskId, cardId, answer) => post(async () => {
      const solo = state.current.solos[taskId];
      const approval = solo?.nativeApprovals?.find((item) => item.id === cardId && item.session === solo.nativeSession?.sessionId);
      if (approval && solo.nativeSession) {
        if (!['Allowed', 'Allow once', 'Rejected', 'Deny'].includes(answer)) throw new Error('Choose Allow or Reject for this request.');
        await client.answerEdit(solo.nativeSession.projectId, approval.session, approval.id,
          { epoch: approval.epoch, approved: answer === 'Allowed' || answer === 'Allow once' });
        return;
      }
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
    onChatMode: (taskId, mode) => post(async () => {
      const chatId = looseOf(taskId)?.id ?? soloOf(taskId)?.chatId;
      if (!chatId) throw new Error('This task has no chat of its own; its mode is set in its lane settings.');
      if (!client.setChatMode) throw new Error('This engine cannot change a chat’s mode.');
      const applied = await client.setChatMode(chatId, mode);
      if (applied !== mode) {
        const word = (m: ChatMode | null) => CHAT_MODES.find((c) => c.value === m)?.label ?? 'its default mode';
        throw new Error(`The engine kept the chat in ${word(applied)}, not ${word(mode)}.`);
      }
    }),
    chatPick: (taskId) => {
      const chatId = looseOf(taskId)?.id ?? soloOf(taskId)?.chatId;
      const known = chatId ? modelOf(chatId) : undefined;
      const provider = known && providerOfFamily(known.model);
      return provider ? { provider, id: known.id } : null;
    },
    onChatModel: (taskId, pick) => post(async () => {
      const chatId = looseOf(taskId)?.id ?? soloOf(taskId)?.chatId;
      if (!chatId) throw new Error('This task has no chat of its own; its model is set in its lane settings.');
      if (!client.setChatModel) throw new Error('This engine cannot change a chat’s model.');
      const [family] = startArgs(pick);
      // The route needs Pi's exact id, so Pi's default on a subscription is sent as the model Pi is set to there.
      const id = pick.id ?? (family === 'GPT' ? defaults.current.gpt : family === 'Claude' ? defaults.current.claude : null);
      if (!id) throw new Error('Pi names no default model for this provider. Choose one of its models.');
      const set = client.setChatModel;
      const turn = (changing.current[chatId] ?? Promise.resolve()).catch(() => {}).then(() => set(chatId, family, id));
      changing.current[chatId] = turn;
      const saved = await turn;
      chosen.current[chatId] = { model: saved.model, id: saved.model_id, after: reads.current.next };
      setLoose((all) => ({ ...all, models: { ...all.models, [chatId]: { model: saved.model, id: saved.model_id } } }));
    }),
    onRenameChat: (taskId, title) => post(async () => {
      const chatId = looseOf(taskId)?.id ?? soloOf(taskId)?.chatId;
      if (!chatId) throw new Error('This task has no chat of its own to rename.');
      if (!client.renameChat) throw new Error('This engine cannot rename a chat.');
      await client.renameChat(chatId, title);
    }),
  };

  const views = useMemo(() => {
    const looseTasks: CalmTask[] = loose.chats.map((c) => ({ id: LOOSE + c.id, chatId: c.id, title: c.title, state: c.busy ? 'running' : 'done',
      note: c.busy ? 'Chat · no folder · working' : 'Chat · no folder', project: '', lane: null, branch: null }));
    const chatPolicy = (chatId: string): Policy | null => {
      const mode = loose.modes[chatId];
      return mode ? { mode, lane: 'this chat', chatId } : null;
    };
    const looseChats = Object.fromEntries(loose.chats.map((c) => [LOOSE + c.id, { ...conversationFromRun(c, loose.runs), policy: chatPolicy(c.id) }]));
    if (!snapshot) return { workspace: { sample: false, project, tasks: looseTasks, spendToday: '' }, conversations: looseChats, changes: {} };
    const workspace = workspaceFromSnapshot(snapshot, { project, sample: false }, solos);
    return {
      workspace: { ...workspace, tasks: [...workspace.tasks, ...looseTasks] },
      conversations: { ...withReadErrors(snapshot, conversationsFromSnapshot(snapshot, natives), sessionErrors),
        ...withSoloPolicies(snapshot, withSoloReadErrors(snapshot, soloConversations(snapshot, solos), sessionErrors), chatPolicy), ...looseChats },
      changes: { ...changesFromSnapshot(snapshot, natives), ...soloChanges(snapshot, solos) },
    };
  }, [snapshot, natives, solos, sessionErrors, project, loose]);

  return { status: error && !snapshot ? 'error' : snapshot ? 'live' : 'loading', error, ...views, routes, retry: () => void refresh(), models,
    team: snapshot ? { teams: snapshot.teams, templates: snapshot.templates, models, modelNames, modelsProblem, pendingEdits: snapshot.pendingEdits ?? [] } : null };
}

/** A solo task's chat carries its own mode, which the engine reports per chat. */
function withSoloPolicies(snapshot: Snapshot, conversations: Record<string, Conversation>, policy: (chatId: string) => Policy | null): Record<string, Conversation> {
  const out = { ...conversations };
  for (const solo of snapshot.soloTasks ?? []) if (out[solo.id]) out[solo.id] = { ...out[solo.id], policy: policy(solo.chatId) };
  return out;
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
